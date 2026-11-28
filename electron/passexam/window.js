const signIn = document.querySelector("#sign-in");
const signInButton = signIn.querySelector("button");
const results = document.querySelector("#results");
const resultList = document.querySelector("#result-list");
const refreshButton = document.querySelector("#refresh-results");
const status = document.querySelector("#status");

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
  signIn.hidden = true;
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
      signIn.hidden = false;
      results.hidden = true;
      status.textContent = "请重新登录。";
    }
  } finally {
    refreshButton.disabled = false;
  }
}

signIn.addEventListener("submit", async event => {
  event.preventDefault();
  signInButton.disabled = true;
  status.textContent = "正在登录…";
  const password = signIn.elements.password.value;
  signIn.elements.password.value = "";
  try {
    if (await window.passExam.signIn(signIn.elements.email.value, password)) {
      await refreshResults();
    } else {
      status.textContent = "登录失败，请检查账号、密码和网络。";
    }
  } catch {
    status.textContent = "暂时无法登录。";
  } finally {
    signInButton.disabled = false;
  }
});

refreshButton.addEventListener("click", refreshResults);
window.passExam.isSignedIn().then(signedIn => {
  if (signedIn) void refreshResults();
  else signIn.hidden = false;
}).catch(() => { status.textContent = "无法读取登录状态。"; });
