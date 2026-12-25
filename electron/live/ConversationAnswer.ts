import type OpenAI from "openai";

// A provider can report "stop" even when the final code block is unfinished.
// Scan once at completion, never while receiving individual deltas.
function hasOpenCodeFence(text: string): boolean {
  let fence = "";
  for (const line of text.split(/\r\n?|\n/)) {
    const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!match) continue;
    const [, marker, suffix] = match;
    if (fence) {
      if (marker.startsWith(fence) && /^[ \t]*$/.test(suffix)) fence = "";
    } else if (marker[0] === "~" || !suffix.includes("`")) {
      // Backticks in the info string indicate an inline code span instead.
      fence = marker;
    }
  }
  return fence !== "";
}

export function requireCompleteAnswer(completion: OpenAI.Chat.ChatCompletion): string {
  const choice = completion.choices[0];
  const text = choice?.message?.content;
  if (choice?.finish_reason !== "stop") throw new Error("答案未完整生成，请重试。");
  if (typeof text !== "string" || !text.trim()) throw new Error("模型未返回有效内容，请重试。");
  if (hasOpenCodeFence(text)) throw new Error("答案中的代码块未闭合，代码可能被截断，请重试。");
  return text;
}
