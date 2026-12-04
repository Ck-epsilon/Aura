/**
 * AuraFolio organizer — Client half.
 *
 * Scans a registered workspace root, groups its files (root and nested), and asks the
 * desktop shell to move the selected ones into category folders. The page has no
 * filesystem of its own: every operation goes through the launcher's file bridge
 * (`organize-scan` / `organize-apply` / `organize-undo`, implemented in
 * launcher/bridge.js), which validates the root against dsh's workspace registry
 * and refuses anything outside it.
 *
 * The safety rules are enforced by the launcher; this panel repeats them so the
 * person knows what will happen before clicking:
 *   - move only, never delete or overwrite (collisions become "name (1).ext");
 *   - ordinary files under a registered workspace root, recursing at most three
 *     directory levels; project directories are never entered;
 *   - skip .git, .aurafolio, node_modules, hidden entries and symlinks;
 *   - at most 500 files per scan / apply; a scan has an 8-second time budget;
 *   - every successful run writes .aurafolio/organize/<ts>.json for undo.
 *
 * The sidebar entry registers only while the `organizer` feature is on. The
 * settings row comes from the rail package's feature registry, which is loaded
 * before this package: a page reload shows the switch, while the panel and the
 * bridge ops need the next application start.
 */
window.__ModuleLoader__.load({
  id: '@aurafolio/organizer',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const PANEL_ID = 'auraf-organizer'
    const BRIDGE_TIMEOUT_MS = 20000
    // Last few manifests per workspace. localStorage survives a page reload, so
    // 撤销 still works without asking the launcher to list a directory.
    const MANIFEST_KEY = 'auraf.organize.manifests'
    const MANIFESTS_PER_ROOT = 20
    const PANEL_SKIP_LIMIT = 50

    // ── 自动整理 ────────────────────────────────────────────────────────────
    // 开关的含义是「帮我保持工作区干净」，不是「给我一个面板」。一轮会话结束后，
    // 根目录的散落文件被移进分类目录；代码与配置永远不自动移，子目录永远不动。
    const AUTO_THROTTLE_MS = 60 * 1000
    const AUTO_SAFE_GROUPS = new Set(['documents', 'sheets', 'slides', 'images', 'audio', 'video', 'archives', 'installers', 'other'])
    // 项目门面不是杂物：这些文件就算被归到文档组也不动。
    const AUTO_KEEP = /^(readme|license|licence|copying|changelog|changes|agents|contributing|code_of_conduct)(\.[^.]*)?$/i
    const AUTO_APPLY_TIMEOUT_MS = 30 * 1000
    let autoEnabled = () => false
    const autoLastRun = new Map()


    const pageStyle = {
      height: '100%',
      overflowY: 'auto',
      overflowX: 'hidden',
      overscrollBehavior: 'contain',
      boxSizing: 'border-box',
      fontSize: '14px',
      lineHeight: '1.6',
      color: 'var(--dsw-alias-label-primary)',
    }
    const contentStyle = {
      maxWidth: '960px',
      margin: '0 auto',
      padding: '0 clamp(24px, 4vw, 48px) 48px',
    }
    const titleStyle = { fontSize: '20px', fontWeight: 500, lineHeight: '28px', paddingTop: '28px', margin: '0 0 8px' }
    const cardStyle = {
      border: '1px solid var(--dsw-alias-border-l1)',
      background: 'var(--dsw-alias-bg-layer-1)',
      borderRadius: '12px',
      padding: '14px 16px',
      margin: '0 0 14px',
    }
    const rowStyle = { display: 'flex', alignItems: 'center', gap: '10px', padding: '5px 0' }
    const labelStyle = {
      flex: '1 1 auto',
      minWidth: 0,
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
    }
    const hintStyle = { color: 'var(--dsw-alias-label-secondary)', fontSize: '11px', marginTop: '2px' }
    const buttonStyle = {
      padding: '5px 12px',
      borderRadius: '8px',
      border: '1px solid var(--dsw-alias-border-l2)',
      background: 'var(--dsw-alias-bg-layer-2)',
      color: 'var(--dsw-alias-label-primary)',
      fontSize: '12px',
      cursor: 'pointer',
    }
    const primaryButtonStyle = {
      ...buttonStyle,
      borderColor: 'transparent',
      background: 'var(--dsw-alias-brand-primary)',
      color: 'var(--dsw-alias-bg-base)',
    }
    const selectStyle = {
      minWidth: '220px',
      maxWidth: '100%',
      padding: '4px 8px',
      borderRadius: '8px',
      border: '1px solid var(--dsw-alias-border-l2)',
      background: 'var(--dsw-alias-bg-layer-2)',
      color: 'var(--dsw-alias-label-primary)',
      fontSize: '12px',
    }

    // One separator for every OS: both Windows and macOS accept '/', so paths
    // built here go through the same lexical checks the launcher performs.
    function joinPath(base, ...parts) {
      const root = String(base || '').replace(/[\\/]+$/, '')
      const tail = parts.map((part) => String(part || '').replace(/^[\\/]+/, '')).join('/')
      return root + '/' + tail
    }

    /** The scan's root-relative directory, with one separator spelling. */
    function sourceDirOf(file) {
      return String((file && file.sourceDir) || '')
        .replace(/\\/g, '/')
        .replace(/^\/+|\/+$/g, '')
    }

    /** Visible/picked identity of a scan row: relative path, not just basename. */
    function fileKey(file) {
      const directory = sourceDirOf(file)
      const name = String((file && file.name) || '')
      return directory ? directory + '/' + name : name
    }

    function comparablePath(value) {
      return String(value || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    }

    /** Map an absolute path the bridge returned back to a scan-relative key. */
    function sourceRelativeKey(root, absolute) {
      const base = comparablePath(root)
      const target = comparablePath(absolute)
      if (target === base) return ''
      if (target.indexOf(base + '/') === 0) return target.slice(base.length + 1)
      return target
    }

    function formatBytes(bytes) {
      if (typeof bytes !== 'number' || !isFinite(bytes) || bytes < 0) return ''
      if (bytes < 1024) return bytes + ' B'
      if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
      return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
    }

    function workspaceLabel(workspace) {
      const title = workspace && typeof workspace.title === 'string' ? workspace.title : ''
      if (title) return title
      const parts = String((workspace && workspace.path) || '')
        .split(/[\\/]/)
        .filter(Boolean)
      return parts.length > 0 ? parts[parts.length - 1] : '未命名工作区'
    }

    function readManifestMap() {
      try {
        const raw = window.localStorage.getItem(MANIFEST_KEY)
        const parsed = raw ? JSON.parse(raw) : {}
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
      } catch (_unreadable) {
        return {}
      }
    }

    function writeManifestMap(map) {
      try {
        window.localStorage.setItem(MANIFEST_KEY, JSON.stringify(map))
      } catch (_unwritable) {
        /* localStorage unavailable: undo is session-only */
      }
    }

    function latestManifest(root) {
      const list = readManifestMap()[root]
      return Array.isArray(list) && list.length > 0 ? list[list.length - 1] : ''
    }

    function rememberManifest(root, manifest) {
      if (!root || !manifest) return
      const map = readManifestMap()
      const list = Array.isArray(map[root]) ? map[root] : []
      map[root] = list.concat([manifest]).slice(-MANIFESTS_PER_ROOT)
      writeManifestMap(map)
    }

    function forgetManifest(root, manifest) {
      const map = readManifestMap()
      const list = Array.isArray(map[root]) ? map[root] : []
      map[root] = list.filter((item) => item !== manifest)
      if (map[root].length === 0) delete map[root]
      writeManifestMap(map)
    }

    /**
     * The rail package owns the page's file bridge and exposes `enqueue` on the
     * same object the shell already polls. Refuse loudly rather than pretending:
     * before the next application start the launcher has no organize ops.
     */
    function enqueue(op, timeoutMs) {
      const shared = typeof window !== 'undefined' ? window.__aurafBridge : null
      if (!shared || typeof shared.enqueue !== 'function') {
        return Promise.reject(
          new Error('桌面文件桥不可用：请重启 AuraFolio，让新版文件桥装载后再试。'),
        )
      }
      try {
        return shared.enqueue(op, timeoutMs || BRIDGE_TIMEOUT_MS)
      } catch (error) {
        return Promise.reject(error)
      }
    }

    /** Root files an automatic pass may move: a plan, nothing touched. */
    async function planAutoMoves(root) {
      const base = String(root || '').replace(/[\\/]+$/, '')
      const scan = await enqueue({ op: 'organize-scan', root: base }, BRIDGE_TIMEOUT_MS)
      const groups = scan && Array.isArray(scan.groups) ? scan.groups : []
      const moves = []
      for (const group of groups) {
        const key = String((group && group.key) || '')
        if (!AUTO_SAFE_GROUPS.has(key)) continue
        for (const file of (group && group.files) || []) {
          if (!file || file.nested === true) continue
          const name = String(file.name || '')
          if (name === '' || AUTO_KEEP.test(name)) continue
          moves.push({ from: joinPath(base, name), to: joinPath(base, group.label, name), group: group.label })
        }
      }
      return { root: base, moves }
    }

    /**
     * One automatic pass: plan, then move. Throttled per workspace so a burst of
     * finished turns cannot scan the same tree four times in a minute.
     * @param root - workspace root.
     * @param options - `{ dryRun, force }` for probes and the panel.
     * @returns summary; never throws.
     */
    async function autoOrganize(root, options) {
      const opts = options || {}
      const base = String(root || '').replace(/[\\/]+$/, '')
      if (base === '') return { root: '', moved: [], error: 'no root' }
      const last = autoLastRun.get(base) || 0
      if (opts.force !== true && Date.now() - last < AUTO_THROTTLE_MS) return { root: base, moved: [], skipped: 'throttled' }
      if (opts.dryRun !== true) autoLastRun.set(base, Date.now())
      try {
        const plan = await planAutoMoves(base)
        if (opts.dryRun === true) return { root: base, dryRun: true, moves: plan.moves }
        if (plan.moves.length === 0) return { root: base, moved: [] }
        const applied = await enqueue({ op: 'organize-apply', root: base, moves: plan.moves }, AUTO_APPLY_TIMEOUT_MS)
        const moved = applied && Array.isArray(applied.moved) ? applied.moved : []
        if (applied && applied.manifest) rememberManifest(base, applied.manifest)
        return { root: base, moved, manifest: (applied && applied.manifest) || '' }
      } catch (error) {
        return { root: base, moved: [], error: readableError(error) }
      }
    }

    function readableError(error) {

      const message = String((error && error.message) || error || '')
      if (message.indexOf('bridge timeout') >= 0) {
        return '桌面文件桥没有响应。文件整理需要重启 AuraFolio（主进程装载 organize-* 操作）后再试。'
      }
      if (message.indexOf('unsupported op') >= 0) {
        return '当前桌面外壳还不支持文件整理。重启 AuraFolio 后再试。'
      }
      return message || '未知错误'
    }

    function Checkbox(props) {
      return h('input', {
        type: 'checkbox',
        checked: Boolean(props.checked),
        disabled: Boolean(props.disabled),
        'aria-label': props.label || '',
        onChange: () => {
          if (typeof props.onChange === 'function') props.onChange()
        },
        style: { flex: '0 0 auto', cursor: props.disabled ? 'not-allowed' : 'pointer' },
      })
    }

    function Notice(props) {
      const { tone, text } = props
      const color =
        tone === 'error'
          ? 'var(--dsw-alias-state-error-primary)'
          : tone === 'ok'
            ? 'var(--dsw-alias-state-success-primary)'
            : 'var(--dsw-alias-label-secondary)'
      return h(
        'div',
        {
          style: {
            ...cardStyle,
            borderColor: tone === 'error' ? 'var(--dsw-alias-state-error-primary)' : undefined,
            color,
            fontSize: '12px',
          },
        },
        text,
      )
    }

    /**
     * Always-mounted turn watcher: a session that stops running ends a turn, and
     * that is the moment the workspace's loose files are safe to move. No UI.
     */
    function AutoOrganizer(props) {
      const useSessions = props && props.useSessions
      const byId = typeof useSessions === 'function' ? useSessions((state) => state && state.byId) : null
      const runningRef = React.useRef(new Set())
      React.useEffect(() => {
        if (!byId || typeof byId !== 'object') return
        const now = new Set()
        for (const session of Object.values(byId)) {
          if (session && session.running === true) now.add(String(session.sessionId || session.id || ''))
        }
        const finished = []
        for (const id of runningRef.current) if (!now.has(id)) finished.push(id)
        runningRef.current = now
        if (finished.length === 0 || !autoEnabled()) return
        const roots = new Set()
        for (const id of finished) {
          const session = byId[id]
          const cwd = session && session.cwd
          if (typeof cwd === 'string' && cwd !== '') roots.add(cwd)
        }
        for (const root of roots) autoOrganize(root).catch(() => {})
      }, [byId])
      return null
    }

    function OrganizerPanel(props) {

      // The main slot passes useWorkspaces as a standard prop (the rail panel
      // reads it the same way). The fallback keeps a preview/harness render safe.
      const fallbackHook = () => undefined
      const useWorkspaces = typeof props.useWorkspaces === 'function' ? props.useWorkspaces : fallbackHook
      const items = useWorkspaces((state) => state.items) || []
      const workspaces = items.filter((item) => item && typeof item.path === 'string' && item.path !== '')

      const [root, setRoot] = React.useState('')
      const [scan, setScan] = React.useState(null)
      const [picked, setPicked] = React.useState({})
      const [busy, setBusy] = React.useState('')
      const [notice, setNotice] = React.useState(null)
      const [manifestTick, bumpManifestTick] = React.useState(0)

      React.useEffect(() => {
        const paths = workspaces.map((item) => item.path)
        if (paths.length === 0) {
          if (root !== '') setRoot('')
          return
        }
        if (!paths.includes(root)) {
          setRoot(paths[0])
          setScan(null)
          setPicked({})
          setNotice(null)
        }
      }, [workspaces.map((item) => item.path).join('\n'), root])

      const undoManifest = React.useMemo(() => latestManifest(root), [root, manifestTick])
      const blocked = busy !== ''

      const chooseRoot = (next) => {
        setRoot(next)
        setScan(null)
        setPicked({})
        setNotice(null)
      }

      const runScan = async (target) => {
        const scanRoot = target || root
        if (!scanRoot) return false
        setBusy('scan')
        setNotice(null)
        try {
          const data = await enqueue({ op: 'organize-scan', root: scanRoot }, BRIDGE_TIMEOUT_MS)
          const groups = data && Array.isArray(data.groups) ? data.groups : []
          setScan({
            root: scanRoot,
            groups,
            skipped: data && Array.isArray(data.skipped) ? data.skipped : [],
            capped: Boolean(data && data.capped),
            truncated: Boolean(data && data.truncated),
            skippedCapped: Boolean(data && data.skippedCapped),
          })
          // Root files are the safe default; nested files are opt-in.
          const defaultPicked = {}
          for (const group of groups) {
            for (const file of group.files) {
              if (file && file.nested !== true) defaultPicked[fileKey(file)] = true
            }
          }
          setPicked(defaultPicked)
          setBusy('')
          if (groups.length === 0) {
            setNotice({
              tone: 'info',
              text: '工作区里没有可整理的文件（递归 3 层；已跳过项目目录、保留目录、隐藏项与符号链接）。',
            })
          }
          return true
        } catch (error) {
          setBusy('')
          setScan(null)
          setNotice({ tone: 'error', text: readableError(error) })
          return false
        }
      }

      const applyMoves = async () => {
        if (!scan) return
        const moves = []
        for (const group of scan.groups) {
          for (const file of group.files) {
            if (picked[fileKey(file)]) {
              const directory = sourceDirOf(file)
              moves.push({
                from: joinPath(scan.root, ...(directory ? directory.split('/') : []), file.name),
                to: joinPath(scan.root, group.label, file.name),
              })
            }
          }
        }
        if (moves.length === 0) {
          setNotice({ tone: 'info', text: '先勾选要整理的文件。' })
          return
        }
        setBusy('apply')
        setNotice(null)
        try {
          const data = await enqueue({ op: 'organize-apply', root: scan.root, moves }, 30000)
          const moved = data && Array.isArray(data.moved) ? data.moved : []
          if (data && data.manifest) {
            rememberManifest(scan.root, data.manifest)
            bumpManifestTick((value) => value + 1)
          }
          const movedKeys = new Set()
          for (const entry of moved) movedKeys.add(sourceRelativeKey(scan.root, entry.from))
          setScan((current) => {
            if (!current) return current
            const groups = current.groups
              .map((group) => ({
                ...group,
                files: group.files.filter((file) => !movedKeys.has(fileKey(file).toLowerCase())),
              }))
              .filter((group) => group.files.length > 0)
            return { ...current, groups }
          })
          setPicked({})
          setBusy('')
          if (moved.length === 0) {
            setNotice({ tone: 'info', text: '没有文件被移动。' })
          } else {
            setNotice({
              tone: 'ok',
              text:
                '已整理 ' + moved.length + ' 个文件' +
                (data.manifest ? '；撤销记录：' + data.manifest : ''),
            })
          }
        } catch (error) {
          setBusy('')
          setNotice({ tone: 'error', text: readableError(error) })
        }
      }

      const undo = async () => {
        if (!root || !undoManifest) {
          setNotice({ tone: 'info', text: '没有可撤销的整理记录。' })
          return
        }
        setBusy('undo')
        setNotice(null)
        try {
          const data = await enqueue({ op: 'organize-undo', root, manifest: undoManifest }, 30000)
          if (data && data.ok === false) {
            const restored = data && Array.isArray(data.restored) ? data.restored.length : 0
            const conflict = data && Array.isArray(data.conflicts) ? data.conflicts[0] : null
            if (data.remainingManifest) {
              forgetManifest(root, undoManifest)
              rememberManifest(root, data.remainingManifest)
            }
            bumpManifestTick((value) => value + 1)
            setBusy('')
            setNotice({
              tone: 'error',
              text:
                '撤销停在冲突项：' +
                (conflict ? conflict.reason + '（' + conflict.to + '）' : '未知冲突') +
                (restored > 0 ? '；本次已移回 ' + restored + ' 个' : '') +
                (data.remainingManifest ? '；剩余记录已保存，处理后可以再撤销' : ''),
            })
            return
          }
          const restored = data && Array.isArray(data.restored) ? data.restored.length : 0
          forgetManifest(root, undoManifest)
          bumpManifestTick((value) => value + 1)
          setBusy('')
          const rescanned = await runScan(root)
          setNotice({ tone: 'ok', text: '已撤销 ' + restored + ' 个文件。' + (rescanned ? '' : '刷新列表失败，请重新扫描。') })
        } catch (error) {
          setBusy('')
          setNotice({ tone: 'error', text: readableError(error) })
        }
      }

      const allFiles = []
      if (scan) {
        for (const group of scan.groups) for (const file of group.files) allFiles.push(file)
      }
      const pickedCount = allFiles.filter((file) => picked[fileKey(file)]).length
      const allSelected = allFiles.length > 0 && pickedCount === allFiles.length
      const nestedCount = allFiles.filter((file) => file.nested === true).length

      const toggleGroup = (group) => {
        const selected = group.files.every((file) => picked[fileKey(file)])
        const next = { ...picked }
        for (const file of group.files) {
          const key = fileKey(file)
          if (selected) delete next[key]
          else next[key] = true
        }
        setPicked(next)
      }

      const toggleFile = (key) => {
        const next = { ...picked }
        if (next[key]) delete next[key]
        else next[key] = true
        setPicked(next)
      }

      const toggleAll = () => {
        if (allSelected) {
          setPicked({})
          return
        }
        const next = {}
        for (const file of allFiles) next[fileKey(file)] = true
        setPicked(next)
      }

      const workspacePicker =
        workspaces.length === 0
          ? h('p', { style: { ...hintStyle, fontSize: '12px' } }, '还没有注册工作区。先在侧栏「项目栈」里添加一个工作区，再回来整理文件。')
          : h(
              'div',
              { style: { ...rowStyle, flexWrap: 'wrap' } },
              h('span', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } }, '工作区'),
              h(
                'select',
                {
                  value: root,
                  disabled: blocked,
                  onChange: (event) => chooseRoot(event.target.value),
                  style: selectStyle,
                  'aria-label': '选择要整理的工作区',
                },
                workspaces.map((item) =>
                  h('option', { key: item.workspaceId || item.path, value: item.path }, workspaceLabel(item)),
                ),
              ),
              h('span', { style: { ...hintStyle, fontSize: '10px', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' } }, root),
            )

      const scanBody = scan
        ? [
            h(
              'div',
              { key: 'head', style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
              h('h3', { style: { fontSize: '13px', fontWeight: 600, margin: 0 } }, '可整理文件'),
              h(
                'span',
                { style: hintStyle },
                allFiles.length + ' 个 · ' + scan.groups.length + ' 组' +
                  (nestedCount > 0 ? ' · 嵌套 ' + nestedCount + ' 个（默认不选）' : ''),
              ),
              h('span', { style: { flex: '1 1 auto' } }),
              h(
                'button',
                { type: 'button', style: buttonStyle, disabled: blocked || allFiles.length === 0, onClick: toggleAll },
                allSelected ? '全不选' : '全选',
              ),
            ),
            scan.capped
              ? h('p', { key: 'cap', style: { ...hintStyle, fontSize: '12px' } }, '文件超过 500 个；本次只列出前 500 个，整理后可以再扫描。')
              : null,
            scan.truncated
              ? h('p', { key: 'truncated', style: { ...hintStyle, fontSize: '12px' } }, '扫描超过 8 秒，已返回完成部分；可以重新扫描继续。')
              : null,
            scan.groups.length === 0
              ? h('p', { key: 'empty', style: { ...hintStyle, fontSize: '12px' } }, '工作区里没有可整理的文件。')
              : scan.groups.map((group) => {
                  const selected = group.files.every((file) => picked[fileKey(file)])
                  return h(
                    'div',
                    {
                      key: group.key,
                      style: { borderTop: '1px solid var(--dsw-alias-border-l1)', paddingTop: '8px', marginTop: '8px' },
                    },
                    h(
                      'label',
                      { style: { ...rowStyle, cursor: blocked ? 'not-allowed' : 'pointer' } },
                      h(Checkbox, { checked: selected, disabled: blocked, label: group.label, onChange: () => toggleGroup(group) }),
                      h('strong', { style: { fontSize: '13px' } }, group.label),
                      h('span', { style: { ...hintStyle, fontSize: '11px' } }, group.files.length + ' 个'),
                    ),
                    group.files.map((file) => {
                      const key = fileKey(file)
                      return h(
                        'label',
                        {
                          key,
                          style: { ...rowStyle, paddingLeft: '24px', cursor: blocked ? 'not-allowed' : 'pointer' },
                        },
                        h(Checkbox, {
                          checked: Boolean(picked[key]),
                          disabled: blocked,
                          label: key,
                          onChange: () => toggleFile(key),
                        }),
                        h('span', { style: labelStyle, title: key }, key),
                        h(
                          'span',
                          { style: { ...hintStyle, flex: '0 0 auto', fontSize: '11px', marginTop: 0 } },
                          (file.ext || '无扩展名') + ' · ' + formatBytes(file.size),
                        ),
                      )
                    }),
                  )
                }),
            h(
              'div',
              { key: 'actions', style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', marginTop: '12px' } },
              h(
                'button',
                {
                  type: 'button',
                  style: primaryButtonStyle,
                  disabled: blocked || pickedCount === 0,
                  onClick: applyMoves,
                },
                busy === 'apply' ? '整理中…' : '整理所选（' + pickedCount + '）',
              ),
              h('span', { style: { ...hintStyle, fontSize: '11px' } }, '移动到工作区根下的分类目录；重名自动加 (1)，绝不覆盖。'),
            ),
            scan.skipped.length > 0
              ? h(
                  'details',
                  { key: 'skipped', style: { marginTop: '12px' } },
                  h(
                    'summary',
                    { style: { cursor: 'pointer', color: 'var(--dsw-alias-label-secondary)', fontSize: '12px' } },
                    '已跳过 ' + scan.skipped.length + ' 项' + (scan.skippedCapped ? '（仅显示前 500 项）' : ''),
                  ),
                  h(
                    'ul',
                    {
                      style: {
                        margin: '8px 0 0',
                        paddingLeft: '18px',
                        fontSize: '12px',
                        color: 'var(--dsw-alias-label-secondary)',
                      },
                    },
                    scan.skipped.slice(0, PANEL_SKIP_LIMIT).map((entry, index) =>
                      h('li', { key: String(index) + entry.name }, entry.name + ' · ' + entry.reason),
                    ),
                    scan.skipped.length > PANEL_SKIP_LIMIT
                      ? h('li', { key: 'more' }, '……还有 ' + (scan.skipped.length - PANEL_SKIP_LIMIT) + ' 项')
                      : null,
                  ),
                )
              : null,
          ]
        : null

      return h(
        'div',
        { style: pageStyle },
        h(
          'div',
          { style: contentStyle },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'baseline', gap: '12px', flexWrap: 'wrap' } },
            h('h2', { style: titleStyle }, '文件整理'),
            h('span', { style: { flex: '1 1 auto' } }),
            typeof props.openStack === 'function'
              ? h('button', { type: 'button', style: buttonStyle, onClick: () => props.openStack() }, '返回项目栈')
              : null,
          ),
          h(
            'p',
            { style: { margin: '0 0 16px', color: 'var(--dsw-alias-label-secondary)', fontSize: '12px' } },
            '递归 3 层，跳过项目目录与保留目录（.git、.aurafolio、node_modules）、隐藏项和符号链接；只移动不删除，重名加 (1)，每次整理都会写一条撤销记录。根目录文件默认勾选，子目录文件默认不勾选。',
          ),
          h(
            'section',
            { style: cardStyle },
            workspacePicker,
            h(
              'div',
              { style: { ...rowStyle, marginTop: '4px' } },
              h(
                'button',
                {
                  type: 'button',
                  style: primaryButtonStyle,
                  disabled: blocked || !root,
                  onClick: () => runScan(root),
                },
                busy === 'scan' ? '扫描中…' : scan ? '重新扫描' : '扫描工作区',
              ),
              scan ? h('span', { style: { ...hintStyle, fontSize: '11px' } }, '整理后可以再扫描，或直接撤销。') : null,
            ),
          ),
          notice ? h(Notice, { tone: notice.tone, text: notice.text }) : null,
          scanBody,
          h(
            'section',
            { style: cardStyle },
            h('h3', { style: { fontSize: '13px', fontWeight: 600, margin: '0 0 6px' } }, '撤销'),
            h(
              'p',
              { style: { ...hintStyle, fontSize: '11px', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', wordBreak: 'break-all' } },
              undoManifest ? '最近一次整理：' + undoManifest : '还没有可撤销的整理记录。整理一次后只需一次点击即可移回。',
            ),
            h(
              'button',
              {
                type: 'button',
                style: buttonStyle,
                disabled: blocked || !root || !undoManifest,
                onClick: undo,
              },
              busy === 'undo' ? '撤销中…' : '撤销最近一次整理',
            ),
          ),
        ),
      )
    }

    /** Sidebar entry icon: a folder with a downward arrow. */
    function FolderIcon(props) {
      const size = props && typeof props.size === 'number' && props.size > 0 ? props.size : 16
      const active = Boolean(props && props.active)
      return h(
        'svg',
        {
          viewBox: '0 0 24 24',
          width: size,
          height: size,
          'aria-hidden': true,
          focusable: 'false',
          style: { display: 'block', opacity: active ? 1 : 0.85 },
        },
        h('path', {
          d: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinejoin: 'round',
        }),
        h('path', {
          d: 'M12 10.5v5M9.5 13 12 15.5 14.5 13',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      )
    }

    return {
      inject: ['aurafolio', 'slots', 'layout'],
      apply(ctx) {
        const prefs = ctx.aurafolio && ctx.aurafolio.prefs
        // Default off: without a registry snapshot (or with `organizer: false`)
        // no sidebar entry and no main panel are registered at all.
        const organizerOn = (snapshot) => Boolean(snapshot && snapshot.organizer === true)
        autoEnabled = () => organizerOn(prefs && typeof prefs.get === 'function' ? prefs.get() : null)


        let mainDispose = null
        let entryDispose = null
        let mounted = false

        // 文件整理靠启动器把请求交给「桌面窗口的页面」去执行（桥队列由那边取走）；
        // 手机浏览器里的队列没人消费，点一次只会干等 20 秒再报「重启 AuraFolio」。
        // 与其挂一个永远失败的入口，不如在触屏上不挂。
        const touchOnly = typeof navigator !== 'undefined' && (
          /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '') ||
          (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
        )

        const mount = () => {
          if (mounted || touchOnly) return
          mounted = true
          try {
            mainDispose = ctx.slots.inject('main', () => {
              try {
                return ctx.slots.register(
                  {
                    name: 'main',
                    key: PANEL_ID,
                    inject: () => ({
                      openStack: () => {
                        try {
                          if (ctx.layout && typeof ctx.layout.selectPanel === 'function') {
                            ctx.layout.selectPanel('aurafolio')
                          }
                        } catch (_noLayout) {}
                      },
                    }),
                  },
                  OrganizerPanel,
                )
              } catch (error) {
                console.error('[aurafolio] organizer panel registration failed', error)
                return () => {}
              }
            })
          } catch (error) {
            mainDispose = null
            mounted = false
            console.error('[aurafolio] organizer panel inject failed', error)
            return
          }
          try {
            entryDispose = ctx.slots.inject('sidebar.panellist', () => {
              try {
                return ctx.slots.register(
                  { name: 'sidebar.panellist', id: PANEL_ID, order: 32, label: () => '文件整理' },
                  FolderIcon,
                )
              } catch (error) {
                console.error('[aurafolio] organizer sidebar entry failed', error)
                return () => {}
              }
            })
          } catch (error) {
            // Do not leave half a feature behind: if the entry cannot be
            // injected, drop the main panel too.
            try {
              if (typeof mainDispose === 'function') mainDispose()
            } catch (_disposeFailed) {}
            mainDispose = null
            entryDispose = null
            mounted = false
            console.error('[aurafolio] organizer sidebar entry inject failed', error)
          }
        }

        const unmount = () => {
          if (!mounted) return
          mounted = false
          for (const dispose of [entryDispose, mainDispose]) {
            try {
              if (typeof dispose === 'function') dispose()
            } catch (_disposeFailed) {}
          }
          entryDispose = null
          mainDispose = null
        }

        const snapshot = prefs && typeof prefs.get === 'function' ? prefs.get() : null
        if (organizerOn(snapshot)) mount()
        if (prefs && typeof prefs.subscribe === 'function') {
          const subscribe = () =>
            prefs.subscribe((next) => {
              if (organizerOn(next)) mount()
              else unmount()
            })
          if (typeof ctx.effect === 'function') {
            ctx.effect(subscribe, 'aurafolio: 文件整理 sidebar gate')
          } else {
            subscribe()
          }
        }

        // 自动整理只需要页面在跑：一轮结束 → 扫一次 → 移走。面板不再是入口。
        ctx.slots.inject('shell.overlay', () => {
          try {
            return ctx.slots.register({ name: 'shell.overlay', id: 'auraf-organizer-auto', order: 998 }, AutoOrganizer)
          } catch (error) {
            console.error('[aurafolio] auto organizer registration failed', error)
            return () => {}
          }
        })
        // 探针：dryRun 只看计划不动文件。
        try {
          window.__aurafAutoOrganize = (root, options) => autoOrganize(root, options)
        } catch (_noWindow) {}
      },
    }
  },
})
