(() => {
  const root = document.documentElement;
  const themeToggle = document.getElementById("themeToggle");
  const themeLabel = document.getElementById("themeLabel");

  const nextTest = document.getElementById("next-test");
  const testResult = document.getElementById("testResult");
  const runTest = document.getElementById("runTest");
  const runLabel = document.getElementById("runLabel");
  const actionNote = document.getElementById("actionNote");
  const deferTest = document.getElementById("deferTest");
  const resetTest = document.getElementById("resetTest");
  const tryDirection = document.getElementById("tryDirection");
  const deferDecision = document.getElementById("deferDecision");
  const decisionMessage = document.getElementById("decisionMessage");

  const initialActionNote = "不需要写一句话。看过结果再定。";
  let testTimer;

  themeToggle.addEventListener("click", () => {
    const isDark = root.dataset.theme === "dark";
    root.dataset.theme = isDark ? "light" : "dark";
    themeLabel.textContent = isDark ? "深色" : "浅色";
    themeToggle.setAttribute("aria-label", isDark ? "切换到深色主题" : "切换到浅色主题");
    themeToggle.setAttribute("aria-pressed", String(!isDark));
  });

  function scrollToBlock(element) {
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    element.scrollIntoView({
      block: "start",
      behavior: reduceMotion ? "auto" : "smooth",
    });
  }

  function clearDecision() {
    decisionMessage.hidden = true;
    decisionMessage.textContent = "";
    tryDirection.disabled = false;
    deferDecision.disabled = false;
  }

  function resetTestState() {
    window.clearTimeout(testTimer);
    document.body.dataset.testState = "initial";

    nextTest.hidden = false;
    testResult.hidden = true;
    runTest.disabled = false;
    runTest.removeAttribute("aria-busy");
    runLabel.textContent = "开始这项检验";
    actionNote.textContent = initialActionNote;
    deferTest.disabled = false;
    deferTest.textContent = "先放一放";
    clearDecision();
  }

  runTest.addEventListener("click", () => {
    if (runTest.disabled) return;

    document.body.dataset.testState = "running";
    runTest.disabled = true;
    runTest.setAttribute("aria-busy", "true");
    runLabel.textContent = "正在查看 9 份首轮交付…";
    actionNote.textContent = "只读检查中。你可以先看上面的猜想。";

    testTimer = window.setTimeout(() => {
      document.body.dataset.testState = "tested";
      nextTest.hidden = true;
      testResult.hidden = false;
      runTest.disabled = false;
      runTest.removeAttribute("aria-busy");
      runLabel.textContent = "开始这项检验";
      actionNote.textContent = initialActionNote;

      testResult.focus({ preventScroll: true });
      scrollToBlock(testResult);
    }, 850);
  });

  deferTest.addEventListener("click", () => {
    actionNote.textContent = "已经放着了。问题留在这里，下次回来还在。";
    deferTest.textContent = "已放着";
    deferTest.disabled = true;
  });

  resetTest.addEventListener("click", () => {
    resetTestState();
    scrollToBlock(nextTest);
  });

  tryDirection.addEventListener("click", () => {
    decisionMessage.hidden = false;
    decisionMessage.textContent =
      "已记下方向（原型演示）：下一轮只改“首轮交出一个能直接用的结果”，先不加新手引导。";
    tryDirection.disabled = true;
    deferDecision.disabled = true;
  });

  deferDecision.addEventListener("click", () => {
    decisionMessage.hidden = false;
    decisionMessage.textContent =
      "先不定。这个猜想和检验结果会留在这里，不会自动变成下一步行动。";
    tryDirection.disabled = true;
    deferDecision.disabled = true;
  });

  resetTestState();
})();
