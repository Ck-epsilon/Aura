'use strict';

(() => {
  const app = document.getElementById('app');
  const ROLE = { framework: '总体定性', producer: '工作包执行', verifier: '独立核验', synthesizer: '综合集成' };
  const OUTCOME = {
    continue: { label: '继续', hint: '带着选中的方向进入下一轮。Folio 不会自动启动它。' },
    accept: { label: '接受', hint: '你接受这一轮的综合报告。它不是对全部目标的自动验收。' },
    stop: { label: '停止', hint: '不再继续这项工作。已有报告和记录保留。' },
    reject: { label: '拒绝', hint: '你不接纳这一轮的综合报告。已有报告和记录保留。' },
  };
  const TASK_STATE = {
    reported: '已返回', report_rejected: '报告未入账，待处理', run_not_returned: '运行未正常交回，待处理',
    awaiting_report: '等待报告入账', running: '执行中', planned: '已安排',
  };
  const JUDGMENT = { supports: '支持这一项', refutes: '反驳这一项', inconclusive: '不足以判断' };
  const BASIS = { measured: '执行者自标为实测', derived: '执行者称由材料推导', assumed: '执行者明示为假设估计' };
  let view = null;
  let flash = '';
  let chosenOutcome = null;
  let chosenOption = null;
  let driftRequired = false;
  let submitting = false;

  function el(tag, className, content) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (content !== undefined && content !== null) node.textContent = String(content);
    return node;
  }

  function add(parent, ...children) {
    for (const child of children.flat()) {
      if (child === null || child === undefined || child === false) continue;
      parent.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return parent;
  }

  function paragraph(className, content) {
    return el('p', className, content);
  }

  function heading(level, content) {
    return el(`h${level}`, '', content);
  }

  function list(items, className = 'point-list') {
    const node = el('ul', className);
    for (const item of items) node.append(el('li', '', item));
    return node;
  }

  function time(value) {
    const date = new Date(value);
    if (!value || Number.isNaN(date.getTime())) return '时间未记录';
    return date.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  }

  function filesLine(files) {
    if (!files.length) return null;
    return paragraph('file-names', `角色列出的文件：${files.join('；')}`);
  }

  function evidenceReason(item) {
    if (!item.retained) return '旧报告没有留存副本，本页不展开原件。';
    if (item.retained.status !== 'unchanged') return '登记时的留存副本当前已改变或不可读，本页不展开它。';
    if (item.bytes > 262144) return '原文超过页面可展开的 256 KiB 上限。';
    return '这份登记原文目前不能作为可复核的留存副本展开。';
  }

  function evidenceStatus(item) {
    if (item.status === 'unchanged') return '读取页面时，工作区原件仍与登记一致。';
    if (item.status === 'changed') return '读取页面时，工作区原件已改变。';
    return '读取页面时，工作区原件已缺失或不可读。';
  }

  function evidenceText(panel, data) {
    panel.replaceChildren();
    const origin = `${evidenceStatus(data)} 这里显示 Folio 登记时留存的原文；每次展开都会重新读取该副本并核对登记摘要，不重新执行文件。原文可能包含制作时写入的本机路径等内部信息，请只在本机核对。`;
    add(panel, paragraph('evidence-origin', origin));
    const hash = paragraph('evidence-hash', `留存副本 SHA-256：${data.sha256}`);
    panel.append(hash);
    const body = el('pre', 'evidence-text');
    body.tabIndex = 0;
    body.textContent = data.text;
    panel.append(body);
  }

  async function openEvidence(item, holder, panel) {
    if (holder.dataset.loading === 'yes') return;
    delete holder.dataset.loaded;
    holder.dataset.loading = 'yes';
    panel.hidden = false;
    panel.className = 'evidence-panel';
    panel.textContent = '正在重新读取留存副本并核对登记摘要…';
    try {
      let response;
      let body = null;
      try {
        response = await fetch(`/api/evidence/${item.id}`, { cache: 'no-store' });
        body = await response.json();
      } catch (error) {
        throw new Error('没能向本机审阅服务取得这份登记原文。');
      }
      if (!response.ok || !body.ok) {
        const message = body && body.error ? body.error.message : '本机服务没有返回这份登记原文。';
        throw new Error(message);
      }
      const data = body.evidence;
      if (!data || data.id !== item.id || data.sha256 !== item.sha256 || data.bytes !== item.bytes
        || data.name !== item.name || typeof data.text !== 'string') {
        throw new Error('页面打开后这项登记可能已经变化，请重新载入这一轮记录后再看。');
      }
      holder.dataset.loaded = 'yes';
      evidenceText(panel, data);
    } catch (error) {
      if (holder.open) {
        panel.className = 'evidence-panel evidence-error';
        panel.textContent = error && error.message ? error.message : '没能读取这份登记原文。';
      }
    } finally {
      delete holder.dataset.loading;
    }
  }

  function evidenceList(evidence) {
    const listNode = el('div', 'evidence-list');
    for (const item of evidence) {
      const statusLabel = item.status === 'unchanged' ? '读取时与登记一致' : (item.status === 'changed' ? '读取时原件已改变' : '读取时原件缺失或不可读');
      const meta = `${item.bytes.toLocaleString('zh-CN')} 字节 · ${statusLabel} · 登记摘要 ${item.sha256.slice(0, 12)}…`;
      if (!item.retained || !item.retained.previewable) {
        const row = el('div', 'evidence-unavailable');
        add(row, el('p', 'evidence-name', item.name), paragraph('evidence-meta', meta), paragraph('evidence-reason', evidenceReason(item)));
        listNode.append(row);
        continue;
      }
      const holder = el('details', 'evidence-item');
      const summary = el('summary');
      add(summary, el('span', 'evidence-name', item.name), el('span', 'evidence-meta', meta));
      const panel = el('div', 'evidence-panel');
      holder.append(summary, panel);
      holder.addEventListener('toggle', () => {
        if (holder.open) {
          panel.hidden = false;
          void openEvidence(item, holder, panel);
        }
        else panel.hidden = true;
      });
      listNode.append(holder);
    }
    return listNode;
  }

  function frameworkReport(frame) {
    const body = el('div', 'report-body');
    if (frame.restatement) add(body, heading(3, '它怎样复述这项任务'), paragraph('text-block', frame.restatement));
    if (frame.boundary) {
      const parts = [
        ['系统内部', frame.boundary.inside],
        ['外部条件与相关方', frame.boundary.outside],
        ['内外交换', frame.boundary.interfaces],
      ].filter(([, items]) => items.length);
      if (parts.length) {
        add(body, heading(3, '它如何划定系统边界'));
        const boundary = el('div', 'boundary');
        for (const [title, items] of parts) {
          const part = el('div', 'boundary-part');
          add(part, el('h4', '', title), list(items));
          boundary.append(part);
        }
        body.append(boundary);
      }
    }
    if (frame.aims.length) add(body, heading(3, '希望达到什么'), list(frame.aims));
    if (frame.tensions.length) add(body, heading(3, '它看到的两难'), list(frame.tensions));
    if (frame.hypotheses.length) add(body, heading(3, '需要检验的判断'), list(frame.hypotheses));
    if (frame.unknowns.length) add(body, heading(3, '一开始就承认的未知'), list(frame.unknowns));
    if (frame.variables.length) {
      add(body, heading(3, '准备观测的变量'));
      for (const item of frame.variables) {
        const block = el('div', 'measurement');
        add(block, el('p', 'measurement-name', item.name), paragraph('', item.definition));
        if (item.measure) add(block, paragraph('measurement-detail', `如何观察：${item.measure}`));
        if (item.scale) add(block, paragraph('measurement-detail', `刻度：${item.scale}`));
        body.append(block);
      }
    }
    if (frame.inquiries.length) {
      add(body, heading(3, '它拆出的工作包'));
      for (const item of frame.inquiries) {
        const block = el('div', 'measurement');
        add(block, el('p', 'measurement-name', item.title || item.key), paragraph('', item.question));
        if (item.deliverable) add(block, paragraph('measurement-detail', `要求交回：${item.deliverable}`));
        body.append(block);
      }
    }
    if (!body.childElementCount) body.append(paragraph('small', '这份报告没有可展示的字段。'));
    return body;
  }

  function producerReport(producer) {
    const body = el('div', 'report-body');
    if (producer.answer) {
      add(body, heading(3, '执行者交回的回答'), paragraph('answer', producer.answer));
    }
    if (producer.method.length) add(body, heading(3, '它说自己是怎样做的'), list(producer.method));
    if (producer.findings.length) add(body, heading(3, '它报告发现了什么'), list(producer.findings));
    if (producer.measurements.length) {
      add(body, heading(3, '它给出的数值'));
      for (const item of producer.measurements) {
        const block = el('div', 'measurement');
        add(block, el('p', 'measurement-name', item.name), el('p', 'measurement-value', item.estimate));
        if (item.unit) add(block, paragraph('measurement-detail', `单位：${item.unit}`));
        if (item.basis) add(block, paragraph('measurement-detail', `依据：${BASIS[item.basis] || item.basis}`));
        if (item.derivation) add(block, paragraph('measurement-detail', item.derivation));
        if (item.source) add(block, paragraph('measurement-detail', `来源：${item.source}`));
        body.append(block);
      }
    }
    if (producer.limitations.length) add(body, heading(3, '它自己承认的限制'), list(producer.limitations));
    if (producer.evidence.length) add(body, heading(3, '登记在案的支撑文件'), evidenceList(producer.evidence));
    else {
      const files = filesLine(producer.files);
      if (files) add(body, heading(3, '它列出的支撑文件'), files);
    }
    if (!body.childElementCount) body.append(paragraph('small', '这份报告没有可展示的字段。'));
    return body;
  }

  function verifierReport(verifier) {
    const body = el('div', 'report-body');
    if (verifier.checks.length) {
      add(body, heading(3, '逐项核验'));
      for (const item of verifier.checks) {
        const block = el('article', 'check');
        const badge = el('span', 'judgment', JUDGMENT[item.judgment] || item.judgment);
        if (item.judgment === 'inconclusive') badge.classList.add('inconclusive');
        if (item.judgment === 'refutes') badge.classList.add('refutes');
        add(block, badge, el('h4', '', '被核验的主张'), paragraph('', item.claim), el('h4', '', '独立观察到什么'), paragraph('', item.observed), el('h4', '', '采用的方法'), paragraph('small', item.method));
        body.append(block);
      }
    }
    if (verifier.notChecked.length) add(body, heading(3, '它明确没有核验'), list(verifier.notChecked));
    if (verifier.evidence.length) add(body, heading(3, '登记在案的核验文件'), evidenceList(verifier.evidence));
    else {
      const files = filesLine(verifier.files);
      if (files) add(body, heading(3, '它自己的核验文件'), files);
    }
    if (!body.childElementCount) body.append(paragraph('small', '这份报告没有可展示的字段。'));
    return body;
  }

  function reportDetails(role, subtitle, body, open, label = ROLE[role]) {
    const details = el('details', 'report');
    if (open) details.open = true;
    const summary = el('summary');
    add(summary, el('strong', '', label), el('span', '', subtitle));
    details.append(summary, body);
    return details;
  }

  function renderReports(cycle) {
    const section = el('section', 'band reports');
    add(section, el('p', 'eyebrow', '直接交回的报告'), heading(2, '读一读角色原本说了什么'),
      paragraph('synth-intro', '上面的综合归并可能替你省去通读，却不能代替原文。下面保留各角色的主张、数值、核验方法和限制。'));
    if (cycle.tasks.some((item) => item.kind === 'framework' && item.reportPresent)) {
      section.append(reportDetails('framework', '它如何界定边界、问题、变量与未知', frameworkReport(cycle.frame), false));
    }
    for (const producer of cycle.producers) {
      const name = producer.inquiryTitle || producer.inquiryKey || '工作包';
      const body = producerReport(producer);
      body.prepend(el('div', 'note attention', '执行者的回答是主张，不是独立的证据。核验者是否支持它，以及哪些部分仍不足以判断，写在下面的核验报告里。'));
      section.append(reportDetails('producer', '交回的主张、方法与数值', body, false, `工作包执行 · ${name}`));
    }
    for (const verifier of cycle.verifiers) {
      const name = verifier.inquiryTitle || verifier.inquiryKey || '工作包';
      section.append(reportDetails('verifier', '它支持什么、不能判断什么、没查什么', verifierReport(verifier), false, `独立核验 · ${name}`));
    }
    if (!section.querySelector('details')) section.append(paragraph('small', '目前没有可展开的当前报告。'));
    return section;
  }

  function renderSynthesis(cycle) {
    const synthesis = cycle.synthesis;
    if (!synthesis) return null;
    const section = el('section', 'band');
    add(section, el('p', 'eyebrow', '综合集成报告'), heading(2, '现在能说的，和还不能说的'),
      paragraph('synth-intro', '这是综合角色对各份报告的归并，是供你判断的意见，不是自动验收结论。'));
    const groups = [
      ['相比前一步，认识有哪些变化', synthesis.changes],
      ['交叉核验后仍能成立的部分', synthesis.agreements],
      ['仍有分歧或言过其实的地方', synthesis.conflicts],
      ['还没有回答的问题', synthesis.unresolved],
    ];
    for (const [title, items] of groups) {
      if (items.length) add(section, heading(3, title), list(items));
    }
    if (synthesis.nextStep && (synthesis.nextStep.question || synthesis.nextStep.why || synthesis.nextStep.action)) {
      const next = el('div', 'next-step');
      add(next, heading(2, '综合角色建议接着弄清什么'));
      if (synthesis.nextStep.question) add(next, heading(3, '问题'), paragraph('', synthesis.nextStep.question));
      if (synthesis.nextStep.why) add(next, heading(3, '为什么值得接着问'), paragraph('', synthesis.nextStep.why));
      if (synthesis.nextStep.action) add(next, heading(3, '它建议怎样检验'), paragraph('', synthesis.nextStep.action));
      section.append(next);
    }
    return section;
  }

  function radioCard(name, value, title, hint, onSelect, checked = false) {
    const label = el('label', 'radio-card');
    const input = el('input');
    input.type = 'radio';
    input.name = name;
    input.value = String(value);
    input.checked = checked;
    input.addEventListener('change', () => { if (input.checked) onSelect(value); });
    const body = el('span', 'radio-body');
    add(body, el('span', 'radio-title', title), el('span', 'radio-hint', hint));
    label.append(input, body);
    return { label, input };
  }

  function renderDecision(cycle) {
    if (cycle.decision) {
      const decision = cycle.decision;
      const meta = OUTCOME[decision.outcome] || { label: decision.outcome };
      const shell = el('section', 'decision-shell');
      shell.setAttribute('aria-label', '已记录的人的决定');
      const recorded = el('div', 'recorded');
      add(recorded, el('p', 'eyebrow', '你的决定已入账'), el('p', 'recorded-label', `你记录了「${meta.label}」`));
      if (decision.rationale) add(recorded, el('p', 'recorded-reason', decision.rationale));
      if (decision.selectedOption) {
        const direction = el('div', 'recorded-direction');
        add(direction, el('p', 'measurement-name', `所选的下一步方向 · 第 ${decision.selectedOption.index} 项`),
          el('p', '', decision.selectedOption.label), paragraph('small', decision.selectedOption.consequence));
        recorded.append(direction);
      }
      if (decision.outcome === 'continue') add(recorded, el('div', 'note', '这个决定没有启动任何运行。要开始下一轮，仍需在命令行另行显式发起。'));
      else if (decision.outcome === 'accept') add(recorded, el('div', 'note', '这是你对当前综合报告的判断，不等于所有目标已自动完成。'));
      else add(recorded, el('div', 'note', '已有报告、支撑文件和这次判断都保留在同一本账中。'));
      recorded.append(el('p', 'recorded-meta', `记录时间：${time(decision.createdAt)}`));
      shell.append(recorded);
      return shell;
    }
    if (!cycle.synthesis || !cycle.synthesis.decision) return null;
    const decision = cycle.synthesis.decision;
    const shell = el('section', 'decision-shell');
    shell.setAttribute('aria-labelledby', 'decision-heading');
    if (flash) shell.append(el('p', 'confirmation', flash));
    const title = el('h2', 'decision-question', decision.question || '你如何看待这一轮的综合报告？');
    title.id = 'decision-heading';
    add(shell, el('p', 'eyebrow', '需要你判断'), title,
      paragraph('decision-help', '综合报告是材料，不是替你作出的选择。写下你的决定和理由；在点击记录之前，不会向账本写入任何内容。'));

    const form = el('form');
    form.noValidate = true;
    const outcomeSet = el('fieldset');
    outcomeSet.append(el('legend', '', '你的判断'));
    const outcomes = el('div', 'outcomes');
    const directionInputs = [];
    let directions = null;
    let errorBox = null;
    let ackWrap = null;
    let ack = null;
    let textarea = null;
    let button = null;

    for (const [value, meta] of Object.entries(OUTCOME)) {
      const card = radioCard('outcome', value, meta.label, meta.hint, (picked) => {
        chosenOutcome = picked;
        if (picked !== 'continue') {
          chosenOption = null;
          for (const item of directionInputs) item.checked = false;
        }
        if (directions) directions.hidden = picked !== 'continue';
      });
      card.input.id = `outcome-${value}`;
      outcomes.append(card.label);
    }
    outcomeSet.append(outcomes);
    form.append(outcomeSet);

    directions = el('fieldset', 'directions');
    directions.hidden = true;
    directions.append(el('legend', '', '如果要继续，选择一条方向'));
    const directionNote = el('p', 'small', '也可以不选这里的选项，直接在下面的理由中写明你要继续的方向。');
    const directionStack = el('div', 'direction-stack');
    decision.options.forEach((option, index) => {
      const number = index + 1;
      const card = radioCard('direction', number, option.label, option.consequence, (picked) => { chosenOption = Number(picked); });
      directionInputs.push(card.input);
      directionStack.append(card.label);
    });
    add(directions, directionNote, directionStack);
    form.append(directions);

    const row = el('div', 'form-row');
    const label = el('label', '', '你的理由');
    label.htmlFor = 'rationale';
    textarea = el('textarea');
    textarea.id = 'rationale';
    textarea.name = 'rationale';
    textarea.maxLength = 20000;
    textarea.placeholder = '哪些证据、取舍或顾虑让你这样决定？';
    add(row, label, textarea);
    form.append(row);

    ackWrap = el('div', 'ack');
    ackWrap.hidden = true;
    const ackLabel = el('label');
    ack = el('input');
    ack.type = 'checkbox';
    ack.id = 'acknowledge-drift';
    add(ackLabel, ack, el('span', '', '我已经看到登记工件或受管来源快照发生了变化，仍要记录这个决定。我知道勾选不会修复那些材料。'));
    ackWrap.append(ackLabel);
    form.append(ackWrap);

    errorBox = el('p', 'form-message');
    errorBox.setAttribute('role', 'alert');
    form.append(errorBox);

    const submitRow = el('div', 'submit-row');
    button = el('button', 'primary', '记录我的决定');
    button.type = 'submit';
    add(submitRow, button, el('span', 'small', '决定写入同一本账；已有记录不会因此被改写。'));
    form.append(submitRow);

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (submitting) return;
      errorBox.textContent = '';
      const rationale = textarea.value;
      if (!chosenOutcome) {
        errorBox.textContent = '请先选择你的判断。';
        return;
      }
      if (!rationale.trim()) {
        if (chosenOutcome === 'continue' && chosenOption === null) errorBox.textContent = '继续需要一条方向：请选择上面的某一项，或写下你要继续的方向和理由。';
        else errorBox.textContent = '请写下你的理由，这会和决定一起保存。';
        textarea.focus();
        return;
      }
      const payload = { cycleId: cycle.id, outcome: chosenOutcome, rationale };
      if (chosenOutcome === 'continue' && chosenOption !== null) payload.selectedOption = chosenOption;
      if (driftRequired && ack.checked) payload.acknowledgeDrift = true;
      submitting = true;
      button.disabled = true;
      button.textContent = '正在核对并记录…';
      try {
        let response;
        let body = null;
        try {
          response = await fetch('/api/judge', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
          body = await response.json();
        } catch (error) {
          errorBox.textContent = '无法确认决定是否已经写入：与 Folio 本机审阅服务的通信中断。请刷新页面并核对账本，不要直接重复提交。';
          return;
        }
        if (!response.ok || !body.ok) {
          const code = body && body.error ? body.error.code : 'REVIEW_REQUEST_FAILED';
          if (code === 'INQUIRY_DRIFT_ACK_REQUIRED') {
            driftRequired = true;
            ackWrap.hidden = false;
            ack.checked = false;
            errorBox.textContent = `本轮登记的工件或受管来源快照与账本中的记录不再一致${body.error.driftCount ? `（${body.error.driftCount} 项）` : ''}。请先核对上面的报告和登记材料；只有你确认已经看到这些差异，才勾选下面的选项。`;
          } else if (code === 'INQUIRY_ALREADY_DECIDED') {
            errorBox.textContent = '这一轮已经有了人的决定。请刷新页面查看账本中的实际记录，不要重复提交。';
          } else if (code === 'INQUIRY_CONTINUATION_NEEDS_DIRECTION') {
            errorBox.textContent = '继续需要一条由你给出的方向：请选择一项，或在理由里写清你要继续的方向。';
          } else if (code === 'INQUIRY_OPTION_REQUIRES_CONTINUATION') {
            errorBox.textContent = '综合方向只用于“继续”。请重新选择你的判断，然后再提交。';
          } else {
            errorBox.textContent = `没有记录成功（${code}）。${body && body.error ? body.error.message : '请核对选择后重试。'}`;
          }
          return;
        }
        flash = '已记录你的决定；下面显示的是账本中的实际记录。';
        await refresh();
      } finally {
        submitting = false;
        if (button.isConnected) {
          button.disabled = false;
          button.textContent = '记录我的决定';
        }
      }
    });

    shell.append(form);
    return shell;
  }

  function render() {
    app.replaceChildren();
    const { mission, cycle, ledger } = view;
    if (!cycle) {
      app.append(el('p', 'eyebrow', '本轮审阅'), heading(1, mission.title || '这个任务还没有调查轮次'),
        paragraph('lede', mission.brief || '还没有可以审阅的记录。'));
      return;
    }
    document.title = `${cycle.title || mission.title || '本轮审阅'} · Folio`;
    const intro = el('header');
    const state = el('div', 'round-state');
    let stateText = '这一轮还没有形成综合报告';
    let stateClass = 'state-tag';
    if (cycle.decision) {
      stateText = '本轮已记录你的决定';
      stateClass += ' recorded';
    } else if (cycle.synthesis) {
      stateText = '报告已形成，等待你的判断';
    } else if (cycle.status === 'blocked' || cycle.tasks.some((item) => ['report_rejected', 'run_not_returned'].includes(item.state))) {
      stateText = '这一轮有角色没有正常交回';
      stateClass += ' attention';
    }
    add(state, el('span', stateClass, stateText), el('span', '', `第 ${cycle.ordinal} 轮 · 开始于 ${time(cycle.createdAt)}`));
    add(intro, el('p', 'eyebrow', '本轮审阅'), heading(1, cycle.title || mission.title || '尚未命名的一轮'),
      paragraph('lede', cycle.goal || mission.brief), state);
    app.append(intro);
    if (flash) app.append(el('p', 'confirmation', flash));

    if (cycle.tasks.length) {
      const columns = cycle.tasks.length <= 4 ? Math.max(1, cycle.tasks.length) : cycle.tasks.length <= 6 ? 3 : 4;
      const roles = el('div', `roles roles-cols-${columns}`);
      for (const item of cycle.tasks) {
        const role = el('div', 'role');
        const status = item.state === 'reported' && item.runStatus === 'returned' ? '已返回，待人核对' : (TASK_STATE[item.state] || '状态未记录');
        let name = ROLE[item.kind] || '角色';
        const taskTitle = String(item.title || '');
        if (item.kind === 'producer' && taskTitle) name += ` · ${taskTitle}`;
        if (item.kind === 'verifier' && taskTitle) name += ` · ${taskTitle.replace(/^核验：/, '')}`;
        add(role, el('strong', '', name), el('span', '', `${status}${item.attempt > 1 ? ` · 第 ${item.attempt} 次` : ''}`));
        roles.append(role);
      }
      app.append(roles);
      if (cycle.supersededAttempts > 0) {
        app.append(paragraph('small roles-note', `账本还保留 ${cycle.supersededAttempts} 次已被替代的旧尝试；这里只显示当前尝试。`));
      }
    }
    if (!ledger.integrity) {
      app.append(el('div', 'note attention', '账本完整性检查没有通过。下面仍显示读到的记录，但不要把它当作可靠的判断依据。'));
    }
    const artifactIssues = cycle.artifacts.registered - cycle.artifacts.unchanged;
    const sourceIssues = cycle.sources.registered - cycle.sources.unchanged;
    if (artifactIssues > 0 || sourceIssues > 0) {
      const changes = [];
      if (artifactIssues > 0) changes.push(`${cycle.artifacts.registered} 项登记工件中，${artifactIssues} 项已改变、缺失或不可读`);
      if (sourceIssues > 0) changes.push(`${cycle.sources.registered} 份受管来源快照中，${sourceIssues} 份已改变、缺失或不可读`);
      app.append(el('div', 'note attention', `登记材料有变化：本轮${changes.join('；')}。记录决定前请先核对。`));
    }

    const synthesis = renderSynthesis(cycle);
    if (synthesis) app.append(synthesis);
    const decision = renderDecision(cycle);
    if (decision) app.append(decision);
    if (!cycle.synthesis && !cycle.decision) {
      const missing = el('section', 'band');
      add(missing, el('p', 'eyebrow', '尚待完成'), heading(2, '这一轮还没有可供你判断的综合报告'),
        paragraph('', '页面只显示账本里已经交回的内容，不填入占位报告，也不代替执行角色继续工作。'));
      app.append(missing);
    }
    app.append(renderReports(cycle));

    const footer = el('footer', 'read-footer');
    add(footer,
      paragraph('', ledger.integrity ? `账本完整性检查为真 · ${ledger.events} 条事件` : `账本完整性检查未通过 · ${ledger.events} 条事件`),
      paragraph('', `本轮登记工件 ${cycle.artifacts.registered} 项，读取时与登记一致的 ${cycle.artifacts.unchanged} 项；受管来源快照 ${cycle.sources.registered} 份，一致的 ${cycle.sources.unchanged} 份。数量只是一个观察，不是报告为真的证明。`),
      paragraph('', '这里的决定是本机上的操作记录，不作身份认证。账本自洽也不说明报告中的事实已经成立。'),
      paragraph('', `页面读取于 ${time(view.readAt)} · 任务 ${mission.id} · 周期 ${cycle.id}`));
    app.append(footer);
  }

  function renderLoadError(error) {
    app.replaceChildren();
    const panel = el('div', 'error-panel');
    add(panel, el('p', 'eyebrow', '本轮审阅'), heading(1, '没能读到这一轮记录'),
      paragraph('', error && error.message ? error.message : '本机审阅服务没有返回记录。'),
      paragraph('fatal-note', '请确认启动页面时使用的 Folio 数据目录仍在，且审阅服务尚未结束。重新读取只会查看同一本账。'));
    const retry = el('button', 'primary', '重新读取');
    retry.type = 'button';
    retry.addEventListener('click', () => { void refresh(); });
    panel.append(retry);
    app.append(panel);
  }

  async function refresh() {
    try {
      const response = await fetch('/api/mission', { cache: 'no-store' });
      let body = null;
      try { body = await response.json(); } catch (error) { throw new Error('本机服务返回了无法辨读的回应。'); }
      if (!response.ok || !body.ok) {
        const message = body && body.error ? body.error.message : '本机服务没有返回记录。';
        throw new Error(message);
      }
      view = body.view;
      chosenOutcome = null;
      chosenOption = null;
      driftRequired = false;
      submitting = false;
      render();
    } catch (error) {
      renderLoadError(error);
    }
  }

  void refresh();
})();
