/* Run with Node 24: node scripts/test-handoff.cjs */
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { Readable } = require('node:stream')
const { pathToFileURL } = require('node:url')

async function main() {
  const api = await import(pathToFileURL(path.join(__dirname, '..', 'packages', 'handoff', 'api.js')).href)
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'auraf-handoff-'))
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'auraf-handoff-out-'))
  const workspaces = new Map([
    ['w1', { id: 'w1', title: '测试项目', path: root }],
    ['gone', { id: 'gone', title: '已移除', path: path.join(outside, 'missing') }],
  ])
  const handler = api.createHandoffHandler({ workspaceRegistry: { get: (id) => workspaces.get(id) } })

  function call({ method = 'GET', route, body, headers = {} }) {
    const req = Readable.from(body === undefined ? [] : [Buffer.isBuffer(body) ? body : Buffer.from(body)])
    req.method = method
    req.url = route
    req.headers = body === undefined ? headers : { 'content-type': 'application/json', 'x-auraf-handoff': '1', ...headers }
    let resolve
    const done = new Promise((yes) => { resolve = yes })
    let sent = false
    const res = {
      get headersSent() { return sent },
      setHeader() {},
      writeHead(status, output) { sent = true; this.status = status; this.output = output },
      end(buffer) {
        const raw = buffer ? Buffer.from(buffer) : Buffer.alloc(0)
        let json = null
        try { json = JSON.parse(raw.toString('utf8')) } catch (_notJson) {}
        resolve({ status: this.status, headers: this.output || {}, body: json, raw })
      },
    }
    return handler(req, res).then(() => done)
  }
  const get = (workspace = 'w1') => call({ route: '/auraf-handoff/documents?workspace=' + encodeURIComponent(workspace) })
  const save = (document, content, revision, workspace = 'w1') => call({
    method: 'POST', route: '/auraf-handoff/save',
    body: JSON.stringify({ workspace, document, content, revision }),
  })
  const docIn = (response, key) => response.body.documents.find((item) => item.key === key)
  let passed = 0
  async function check(name, run) {
    await run()
    passed++
    console.log('ok', passed, name)
  }

  try {
    await check('host memory endpoint is a read-only V8 heap sample', async () => {
      const response = await call({ route: '/auraf-handoff/memory' })
      assert.equal(response.status, 200)
      assert.equal(typeof response.body.memory.usedBytes, 'number')
      assert.equal(typeof response.body.memory.limitBytes, 'number')
      assert.equal(typeof response.body.memory.totalBytes, 'number')
      assert.equal(typeof response.body.memory.rssBytes, 'number')
      assert.equal(typeof response.body.memory.sampledAt, 'number')
      assert.ok(response.body.memory.limitBytes > 0)
      assert.ok(response.body.memory.usedBytes > 0)
      assert.ok(response.body.memory.rssBytes > 0)
      assert.equal(response.headers['cache-control'], 'no-store, max-age=0')
      assert.equal(response.headers['x-auraf-handoff'], '1')
    })

    await check('missing files read as empty snapshots without creating anything', async () => {
      const response = await get()
      assert.equal(response.status, 200)
      assert.equal(response.body.workspace.title, '测试项目')
      assert.deepEqual(response.body.documents.map((item) => item.filename), ['HANDOFF.md', 'AGENTS.md'])
      for (const item of response.body.documents) {
        assert.equal(item.exists, false)
        assert.equal(item.content, '')
        assert.equal(item.revision, null)
      }
      assert.deepEqual(await fs.readdir(root), [])
      assert.equal(response.headers['cache-control'], 'no-store, max-age=0')
      assert.equal(response.headers['x-auraf-handoff'], '1')
    })

    let firstRevision
    await check('save creates only HANDOFF.md with the exact UTF-8 text', async () => {
      const text = '# 交接\n\n- 目标：删掉旧功能\n- 下一步：验收新窗口\n'
      const response = await save('handoff', text, null)
      assert.equal(response.status, 200)
      assert.equal(response.body.ok, true)
      assert.equal(response.body.document.content, text)
      firstRevision = response.body.document.revision
      assert.match(firstRevision, /^sha256:[0-9a-f]{64}$/)
      assert.equal(await fs.readFile(path.join(root, 'HANDOFF.md'), 'utf8'), text)
      assert.deepEqual((await fs.readdir(root)).sort(), ['HANDOFF.md'])
      assert.equal(docIn(await get(), 'agents').exists, false)
    })

    await check('stale or missing revision never overwrites a newer file', async () => {
      for (const old of [null, 'sha256:' + '0'.repeat(64)]) {
        const response = await save('handoff', 'external change lost', old)
        assert.equal(response.status, 409)
        assert.equal(response.body.error, 'conflict')
        assert.equal(response.body.document.content, '# 交接\n\n- 目标：删掉旧功能\n- 下一步：验收新窗口\n')
        assert.equal(response.body.document.revision, firstRevision)
      }
      assert.match(await fs.readFile(path.join(root, 'HANDOFF.md'), 'utf8'), /下一步：验收新窗口/)
    })

    await check('matching revision edits in place without creating sidecars', async () => {
      const text = '# 交接\n\n现在只剩最终验收。\n'
      const response = await save('handoff', text, firstRevision)
      assert.equal(response.status, 200)
      assert.notEqual(response.body.document.revision, firstRevision)
      assert.equal(await fs.readFile(path.join(root, 'HANDOFF.md'), 'utf8'), text)
      firstRevision = response.body.document.revision
      assert.deepEqual(await fs.readdir(root), ['HANDOFF.md'])
    })

    await check('existing AGENTS.md is returned verbatim and CRLF survives an edit', async () => {
      const original = Buffer.from('# Rules\r\n\r\nKeep this line.\r\n', 'utf8')
      await fs.writeFile(path.join(root, 'AGENTS.md'), original)
      const before = docIn(await get(), 'agents')
      assert.equal(before.content, '# Rules\n\nKeep this line.\n')
      assert.equal(before.eol, 'crlf')
      assert.equal(before.size, original.length)
      assert.equal(before.revision, 'sha256:' + require('node:crypto').createHash('sha256').update(original).digest('hex'))
      const saved = await save('agents', '# Rules\n\nChanged.\n', before.revision)
      assert.equal(saved.status, 200)
      assert.equal(saved.body.document.eol, 'crlf')
      assert.deepEqual(await fs.readFile(path.join(root, 'AGENTS.md')), Buffer.from('# Rules\r\n\r\nChanged.\r\n'))
      const after = docIn(await get(), 'agents')
      assert.equal(after.content, '# Rules\n\nChanged.\n')
      assert.equal(after.revision, saved.body.document.revision)
      assert.equal((await get()).status, 200)
    })

    await check('UTF-8 BOM and bare LF round-trip without corruption', async () => {
      const raw = Buffer.from('\uFEFF# Rules\nUse LF.\n', 'utf8')
      await fs.writeFile(path.join(root, 'AGENTS.md'), raw)
      const before = docIn(await get(), 'agents')
      assert.equal(before.eol, 'lf')
      assert.equal(before.content, '\uFEFF# Rules\nUse LF.\n')
      const response = await save('agents', before.content, before.revision)
      assert.equal(response.status, 200)
      assert.equal(response.body.document.revision, before.revision)
      assert.deepEqual(await fs.readFile(path.join(root, 'AGENTS.md')), raw)
    })

    await check('unknown workspace, document, revision shape and routes are refused', async () => {
      assert.equal((await get('not-registered')).status, 404)
      assert.equal((await get('gone')).status, 404)
      assert.equal((await save('settings', 'x', null)).status, 400)
      assert.equal((await save('handoff', 'x', 'not-a-revision')).status, 400)
      assert.equal((await save('handoff', 'x', null, '../other')).status, 404)
      assert.equal((await save('handoff', 42, null)).status, 400)
      assert.equal((await call({ method: 'PUT', route: '/auraf-handoff/save' })).status, 405)
      assert.equal((await call({ route: '/auraf-handoff/other?workspace=w1' })).status, 404)
      assert.equal((await call({ method: 'GET', route: '/elsewhere' })).status, 404)
      assert.equal(await fs.readFile(path.join(root, 'HANDOFF.md'), 'utf8'), '# 交接\n\n现在只剩最终验收。\n')
    })

    await check('POST requires JSON and the custom Folio marker', async () => {
      const body = JSON.stringify({ workspace: 'w1', document: 'handoff', content: 'x', revision: null })
      assert.equal((await call({ method: 'POST', route: '/auraf-handoff/save', body, headers: { 'x-auraf-handoff': '' } })).status, 403)
      const noType = await call({ method: 'POST', route: '/auraf-handoff/save', body, headers: { 'content-type': 'text/plain' } })
      assert.equal(noType.status, 415)
      assert.equal((await call({ method: 'POST', route: '/auraf-handoff/save', body: '{oops' })).status, 400)
      assert.equal((await call({ method: 'POST', route: '/auraf-handoff/save', body: [] })).status, 400)
      assert.equal((await call({ method: 'POST', route: '/auraf-handoff/save', body: '' })).status, 400)
      assert.equal(await fs.readFile(path.join(root, 'HANDOFF.md'), 'utf8'), '# 交接\n\n现在只剩最终验收。\n')
    })

    await check('oversize content is rejected without touching the old file', async () => {
      const response = await save('handoff', 'x'.repeat(api.MAX_DOCUMENT_BYTES + 1), firstRevision)
      assert.equal(response.status, 413)
      assert.equal(response.body.error, 'too_large')
      assert.equal(await fs.readFile(path.join(root, 'HANDOFF.md'), 'utf8'), '# 交接\n\n现在只剩最终验收。\n')
    })

    await check('two saves from the same revision yield one winner and one conflict', async () => {
      const [a, b] = await Promise.all([
        save('handoff', 'from tab A\n', firstRevision),
        save('handoff', 'from tab B\n', firstRevision),
      ])
      const sorted = [a, b].sort((x, y) => x.status - y.status)
      assert.deepEqual(sorted.map((item) => item.status), [200, 409])
      assert.equal(sorted[1].body.error, 'conflict')
      assert.equal(sorted[1].body.document.content, sorted[0].body.document.content)
      assert.equal(await fs.readFile(path.join(root, 'HANDOFF.md'), 'utf8'), sorted[0].body.document.content)
      firstRevision = sorted[0].body.document.revision
      assert.deepEqual((await fs.readdir(root)).sort(), ['AGENTS.md', 'HANDOFF.md'])
    })

    await check('a directory or non-UTF-8 file blocks only that document', async () => {
      const outsideAgents = path.join(outside, 'agents-real.md')
      await fs.writeFile(outsideAgents, 'do not change\n')
      const saved = await fs.readFile(path.join(root, 'AGENTS.md'))
      await fs.writeFile(path.join(root, 'AGENTS.md'), Buffer.from([0xff, 0xfe, 0x00]))
      const response = await get()
      assert.equal(response.status, 200)
      assert.equal(docIn(response, 'handoff').exists, true)
      assert.equal(docIn(response, 'agents').error.code, 'not_utf8')
      assert.equal((await save('agents', 'bad overwrite', null)).status, 422)
      assert.deepEqual(await fs.readFile(path.join(root, 'AGENTS.md')), Buffer.from([0xff, 0xfe, 0x00]))
      await fs.writeFile(path.join(root, 'AGENTS.md'), saved)
      await fs.mkdir(path.join(root, 'HANDOFF.md.dir'))
      await fs.rename(path.join(root, 'HANDOFF.md'), path.join(root, 'saved-handoff'))
      await fs.rename(path.join(root, 'HANDOFF.md.dir'), path.join(root, 'HANDOFF.md'))
      const directoryState = await get()
      assert.equal(docIn(directoryState, 'handoff').error.code, 'unsafe_file')
      assert.equal(docIn(directoryState, 'agents').exists, true)
      assert.equal((await save('handoff', 'replace folder', null)).status, 409)
      await fs.rm(path.join(root, 'HANDOFF.md'), { recursive: true })
      await fs.rename(path.join(root, 'saved-handoff'), path.join(root, 'HANDOFF.md'))
      assert.equal(await fs.readFile(outsideAgents, 'utf8'), 'do not change\n')
    })

    await check('a symlink at either document name is never followed', async () => {
      const original = await fs.readFile(path.join(root, 'HANDOFF.md'))
      const backup = path.join(root, 'HANDOFF.md.saved')
      await fs.rename(path.join(root, 'HANDOFF.md'), backup)
      const secret = path.join(outside, 'secret.md')
      await fs.writeFile(secret, 'outside secret\n')
      try {
        await fs.symlink(secret, path.join(root, 'HANDOFF.md'), 'file')
      } catch (error) {
        await fs.rename(backup, path.join(root, 'HANDOFF.md'))
        if (error.code === 'EPERM' || error.code === 'EACCES') {
          console.log('skip symlink case: this Windows account cannot create file symlinks')
          return
        }
        throw error
      }
      const state = await get()
      assert.equal(docIn(state, 'handoff').error.code, 'unsafe_file')
      assert.equal((await save('handoff', 'overwrite symlink', null)).status, 409)
      assert.equal(await fs.readFile(secret, 'utf8'), 'outside secret\n')
      await fs.unlink(path.join(root, 'HANDOFF.md'))
      await fs.rename(backup, path.join(root, 'HANDOFF.md'))
    })

    await check('a directory junction is never traversed or replaced', async () => {
      const original = path.join(root, 'HANDOFF.md')
      const backup = path.join(root, 'HANDOFF.md.before-junction')
      const junction = original
      const targetSentinel = path.join(outside, 'HANDOFF.md')
      await fs.rename(original, backup)
      await fs.writeFile(targetSentinel, 'outside directory stays untouched\n')
      try {
        await fs.symlink(outside, junction, 'junction')
        assert.equal((await fs.lstat(junction)).isSymbolicLink(), true)
        const state = await get()
        assert.equal(docIn(state, 'handoff').error.code, 'unsafe_file')
        assert.equal(docIn(state, 'agents').exists, true)
        assert.equal((await save('handoff', 'must not enter junction', null)).status, 409)
        assert.equal(await fs.readFile(targetSentinel, 'utf8'), 'outside directory stays untouched\n')
        assert.equal((await fs.readdir(outside)).includes('must not enter junction'), false)
      } finally {
        await fs.unlink(junction)
        await fs.unlink(targetSentinel)
        await fs.rename(backup, original)
      }
    })

    await check('no old memory directory or temporary file was produced', async () => {
      const names = await fs.readdir(root)
      assert.deepEqual(names.sort(), ['AGENTS.md', 'HANDOFF.md'])
      assert.equal(names.some((name) => name.startsWith('.') && name.endsWith('.tmp')), false)
      await assert.rejects(fs.lstat(path.join(root, '.aurafolio', 'memory')), { code: 'ENOENT' })
      assert.ok((await fs.readFile(path.join(root, 'HANDOFF.md'), 'utf8')).length > 0)
    })

    console.log(`\n${passed} checks passed`)
  } finally {
    workspaces.delete('w1')
    await fs.rm(root, { recursive: true, force: true })
    await fs.rm(outside, { recursive: true, force: true })
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1 })
