const authPanel = document.querySelector("#auth-panel");
const authForm = document.querySelector("#auth-form");
const authHeading = document.querySelector("#auth-heading");
const authButton = authForm.querySelector('button[type="submit"]');
const switchAuthButton = document.querySelector("#switch-auth");
const passwordRequirements = document.querySelector("#password-requirements");
const passwordField = authForm.elements.password;
const results = document.querySelector("#results");
const resultList = document.querySelector("#result-list");
const refreshButton = document.querySelector("#refresh-results");
const status = document.querySelector("#status");
let authMode = "login";

function showAuth(mode) {
  authMode = mode;
  const registering = mode === "register";
  authHeading.textContent = registering ? "注册 PassWisely 账号" : "登录 PassWisely";
  authButton.textContent = registering ? "注册并登录" : "登录";
  switchAuthButton.textContent = registering ? "已有账号？登录" : "注册账号";
  passwordField.value = "";
  passwordField.autocomplete = registering ? "new-password" : "current-password";
  passwordField.maxLength = 32;
  passwordField.minLength = 8;
  passwordRequirements.textContent = registering ? "注册密码须为 8 至 32 个字符，且包含字母和数字。" : "登录密码须为 8 至 32 个字符。";
  passwordRequirements.hidden = false;
  passwordField.setAttribute("aria-describedby", passwordRequirements.id);
  authPanel.hidden = false;
  results.hidden = true;
}

function createTextElement(tag, text) {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

function showResult(result) {
  const article = document.createElement("article");
  const date = new Date(result.createdAt);
  const title = Number.isNaN(date.getTime()) ? "题目" : date.toLocaleString("zh-CN");
  article.append(
    createTextElement("h3", title),
    createTextElement("pre", result.questionMarkdown),
    createTextElement("h4", "参考答案"),
    createTextElement("pre", result.answerMarkdown),
  );
  return article;
}

async function refreshResults() {
  authPanel.hidden = true;
  results.hidden = false;
  refreshButton.disabled = true;
  status.textContent = "正在读取结果…";
  try {
    const items = await window.passExam.results();
    resultList.replaceChildren(...items.map(showResult));
    status.textContent = items.length ? "" : "暂无题目。可从 PassExam 菜单选择显示器并开始采集。";
  } catch {
    resultList.replaceChildren();
    if (await window.passExam.isSignedIn().catch(() => false)) {
      status.textContent = "暂时无法读取结果，请稍后刷新。";
    } else {
      showAuth("login");
      status.textContent = "请重新登录。";
    }
  } finally {
    refreshButton.disabled = false;
  }
}

authForm.addEventListener("submit", async event => {
  event.preventDefault();
  if (authButton.disabled) return;
  authButton.disabled = true;
  switchAuthButton.disabled = true;
  const registering = authMode === "register";
  status.textContent = registering ? "正在注册…" : "正在登录…";
  const password = passwordField.value;
  passwordField.value = "";
  try {
    const result = await window.passExam.authenticate(authMode, authForm.elements.email.value, password);
    status.textContent = result.success ? "已登录。可在 PassExam 菜单栏开始采集。" : result.message;
  } catch {
    status.textContent = registering ? "暂时无法注册。" : "暂时无法登录。";
  } finally {
    authButton.disabled = false;
    switchAuthButton.disabled = false;
  }
});

switchAuthButton.addEventListener("click", () => {
  showAuth(authMode === "login" ? "register" : "login");
  status.textContent = "";
});
refreshButton.addEventListener("click", refreshResults);
window.passExam.onShowResults(() => { void refreshResults(); });
window.passExam.isSignedIn().then(signedIn => {
  if (signedIn) void refreshResults();
  else showAuth("login");
}).catch(() => { status.textContent = "无法读取登录状态。"; });
