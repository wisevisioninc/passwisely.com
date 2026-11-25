"use client";

/* The original brand asset is intentionally rendered without an image service. */
/* eslint-disable @next/next/no-img-element */

import { useEffect, useId, useState } from "react";
import "./landing-demo.css";

type Locale = "zh" | "en";
type DemoIcon =
  | "code"
  | "play"
  | "pause"
  | "previous"
  | "next"
  | "camera"
  | "audio"
  | "mic"
  | "spark"
  | "check";

function DemoGlyph({ name, size = 18 }: { name: DemoIcon; size?: number }) {
  const paths: Record<DemoIcon, React.ReactNode> = {
    code: <path d="m8 6-6 6 6 6m8-12 6 6-6 6m-2-15-4 18" />,
    play: <path d="m9 5 10 7-10 7V5Z" fill="currentColor" stroke="none" />,
    pause: <path d="M8 5v14M16 5v14" strokeWidth="4" />,
    previous: <path d="m14 6-6 6 6 6" />,
    next: <path d="m10 6 6 6-6 6" />,
    camera: (
      <>
        <rect x="3" y="6" width="18" height="14" rx="3" />
        <path d="m8 6 2-3h4l2 3" />
        <circle cx="12" cy="13" r="3" />
      </>
    ),
    audio: <path d="M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4" />,
    mic: (
      <>
        <rect x="9" y="3" width="6" height="11" rx="3" />
        <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
      </>
    ),
    spark: (
      <path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3Z" />
    ),
    check: <path d="m5 12 4 4L19 6" />,
  };
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  );
}

const HEIGHTS = [4, 2, 0, 3, 2, 5];
const WATER = HEIGHTS.map((height, index) => {
  const left = Math.max(...HEIGHTS.slice(0, index + 1));
  const right = Math.max(...HEIGHTS.slice(index));
  return Math.min(left, right) - height;
});

/* Elevation map for [4, 2, 0, 3, 2, 5]: bars plus trapped water (9 units). */
function ElevationMap({ pointers }: { pointers: boolean }) {
  const column = 42;
  const rowHeight = 20;
  const rows = 5;
  const width = HEIGHTS.length * column;
  const height = rows * rowHeight;
  return (
    <svg
      className="pw-demo-map"
      viewBox={`0 0 ${width} ${height + 22}`}
      aria-hidden="true"
    >
      {Array.from({ length: rows + 1 }, (_, row) => (
        <line
          key={row}
          x1="0"
          x2={width}
          y1={row * rowHeight}
          y2={row * rowHeight}
          className="pw-demo-map-grid"
        />
      ))}
      {HEIGHTS.map((bar, index) => {
        const x = index * column + 3;
        const y = height - (bar + WATER[index]) * rowHeight;
        return (
          <g key={index}>
            {WATER[index] > 0 && (
              <>
                <rect
                  className="pw-demo-map-water"
                  x={x}
                  y={y}
                  width={column - 6}
                  height={WATER[index] * rowHeight}
                  rx="2"
                />
                <path
                  className="pw-demo-map-surface"
                  d={`M${x + 2} ${y + 1}h${column - 10}`}
                />
              </>
            )}
            <rect
              className="pw-demo-map-bar"
              x={x}
              y={height - bar * rowHeight}
              width={column - 6}
              height={bar * rowHeight}
              rx="2"
            />
            <text x={x + (column - 6) / 2} y={height + 16}>
              {pointers && index === 0 ? "L" : pointers && index === HEIGHTS.length - 1 ? "R" : bar}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

const copy = {
  zh: {
    region: "PassWisely 交互式产品演示",
    window: "编程练习",
    example: "输入与输出",
    assistant: "PassWisely 助手",
    playback: "播放控制",
    question: "接雨水",
    instructions: "给定每根柱子的高度（宽度为 1），计算下雨之后最多能接多少雨水。",
    captured: "已截取题目",
    interviewer: "提问者",
    status: ["聆听中", "生成解答", "追问中"],
    tabs: ["转录", "回答"],
    systemAudio: "系统音频",
    microphone: "麦克风",
    transcript: [
      ["提问者", "给一组柱子的高度，下雨之后最多能接多少水？"],
      ["我", "柱子的宽度都是 1，对吗？"],
      ["提问者", "对，宽度都是 1，先说说你的思路。"],
    ],
    context: "已组合上下文",
    contextItems: ["对话转录", "题目截图"],
    kicker: "解题思路",
    responseTitle: "每一列的水位，取决于两侧最高柱子中较矮的一方。",
    responseBody: "左右指针相向移动，每次处理较矮的一侧，累加「当前最高值 − 柱高」。",
    complexity: ["时间 O(n)", "空间 O(1)"],
    followupQuestion: "能把额外空间降到 O(1) 吗？",
    followupTitle: "可以：双指针不需要额外数组。",
    followupBody: "较矮一侧的最高值已经确定了水位上限，边移动边累加即可。",
    tests: "边界检查",
    meNote: "先讲按列计算，再说明空间优化。",
    stages: [
      { title: "捕捉问题", text: "合并转录与题目截图" },
      { title: "梳理思路", text: "查看思路、代码与复杂度" },
      { title: "接住追问", text: "沿用上下文，检查边界情况" },
    ],
    play: "播放演示",
    pause: "暂停演示",
    previous: "上一步",
    next: "下一步",
    stageLabel: "演示步骤",
    caption: "演示内容为预设示例。",
    codeLabel: "Python 示例代码",
  },
  en: {
    region: "PassWisely interactive product demo",
    window: "Coding practice",
    example: "Input & output",
    assistant: "PassWisely assistant",
    playback: "Playback controls",
    question: "Trapping rain water",
    instructions:
      "Given the height of each bar (width 1), compute how much water can be trapped after it rains.",
    captured: "Question captured",
    interviewer: "Interviewer",
    status: ["Listening", "Answering", "Follow-up"],
    tabs: ["Transcript", "Answer"],
    systemAudio: "System audio",
    microphone: "Microphone",
    transcript: [
      ["Interviewer", "Given the bar heights, how much water can be trapped after it rains?"],
      ["Me", "Every bar has a width of 1, right?"],
      ["Interviewer", "Yes, width 1. Walk me through your approach."],
    ],
    context: "Context combined",
    contextItems: ["Transcript", "Screenshot"],
    kicker: "Approach",
    responseTitle: "Each column fills to the shorter of its two tallest walls.",
    responseBody:
      "Move two pointers inward, always from the shorter side, and add running max − height.",
    complexity: ["Time O(n)", "Space O(1)"],
    followupQuestion: "Can you reduce the extra space to O(1)?",
    followupTitle: "Yes. Two pointers need no extra arrays.",
    followupBody:
      "The shorter side's running maximum already caps the water level, so add as you move.",
    tests: "Edge cases",
    meNote: "Start per column, then explain the space optimization.",
    stages: [
      { title: "Capture the question", text: "Combine transcript and screenshot" },
      { title: "Build an approach", text: "See the reasoning and code" },
      { title: "Handle the follow-up", text: "Continue with the same context" },
    ],
    play: "Play demo",
    pause: "Pause demo",
    previous: "Previous step",
    next: "Next step",
    stageLabel: "Demo steps",
    caption: "This demo uses scripted examples.",
    codeLabel: "Example Python code",
  },
};

const answerCode = [
  "def trap(h):",
  "    l, r = 0, len(h) - 1",
  "    lmax = rmax = water = 0",
  "    while l < r:",
  "        if h[l] < h[r]:",
  "            lmax = max(lmax, h[l])",
  "            water += lmax - h[l]",
  "            l += 1",
  "        else:",
  "            rmax = max(rmax, h[r])",
  "            water += rmax - h[r]",
  "            r -= 1",
  "    return water",
];

const testCases = [
  ["trap([4, 2, 0, 3, 2, 5])", "9"],
  ["trap([2, 0, 2])", "2"],
  ["trap([])", "0"],
];

export function LandingDemo({ locale }: { locale: Locale }) {
  const t = copy[locale];
  const [stage, setStage] = useState(0);
  const [playing, setPlaying] = useState(false);
  const captionId = useId();
  const stageCount = t.stages.length;

  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => {
      setStage((current) => (current + 1) % stageCount);
    }, 6000);
    return () => window.clearInterval(timer);
  }, [playing, stageCount]);

  function goTo(next: number) {
    setPlaying(false);
    setStage((next + stageCount) % stageCount);
  }

  return (
    <figure
      className={`pw-demo${playing ? " pw-demo-playing" : ""}`}
      data-stage={stage}
      aria-label={t.region}
      aria-describedby={captionId}
    >
      <div className="pw-demo-window">
        <div className="pw-demo-toolbar">
          <div className="pw-demo-title">
            <span><DemoGlyph name="code" size={17} /></span>
            {t.window}
          </div>
          <div className="pw-demo-playbuttons" role="group" aria-label={t.playback}>
            <button type="button" onClick={() => goTo(stage - 1)} aria-label={t.previous}>
              <DemoGlyph name="previous" />
            </button>
            <button
              type="button"
              className="pw-demo-play"
              onClick={() => setPlaying((value) => !value)}
              aria-label={playing ? t.pause : t.play}
              aria-pressed={playing}
            >
              <DemoGlyph name={playing ? "pause" : "play"} size={16} />
              <span>{playing ? t.pause : t.play}</span>
            </button>
            <button type="button" onClick={() => goTo(stage + 1)} aria-label={t.next}>
              <DemoGlyph name="next" />
            </button>
          </div>
        </div>

        <div className="pw-demo-steps" role="group" aria-label={t.stageLabel}>
          {t.stages.map((item, index) => (
            <button
              type="button"
              key={index}
              aria-pressed={index === stage}
              onClick={() => goTo(index)}
            >
              <span className="pw-demo-stepnumber" aria-hidden="true">0{index + 1}</span>
              <span>
                <strong>{item.title}</strong>
                <small>{item.text}</small>
              </span>
              {index === stage && <i className="pw-demo-progress" />}
            </button>
          ))}
        </div>

        <div className="pw-demo-body">
          <section className="pw-demo-problem">
            <div className="pw-demo-problemhead">
              <span>Python</span>
              {stage === 0 && (
                <span className="pw-demo-capture">
                  <DemoGlyph name="camera" size={13} />
                  {t.captured}
                </span>
              )}
            </div>
            <h3>{t.question}</h3>
            <p>{t.instructions}</p>

            <div className="pw-demo-figure">
              <span>{t.example}</span>
              <div>
                <code>[{HEIGHTS.join(", ")}]</code>
                <code className="pw-demo-result">→ {testCases[0][1]}</code>
              </div>
              <ElevationMap pointers={stage === 1} />
            </div>
          </section>

          <section className="pw-demo-assistant" aria-label={t.assistant}>
            <div className="pw-demo-bar">
              <img src="/passwisely-logo-192.png" width="30" height="30" alt="" />
              <span className="pw-demo-brand">PassWisely</span>
              <span className="pw-demo-status">
                <i />
                {t.status[stage]}
              </span>
            </div>
            <div className="pw-demo-tabs" aria-hidden="true">
              <span className={stage === 0 ? "is-active" : ""}>{t.tabs[0]}</span>
              <span className={stage === 0 ? "" : "is-active"}>{t.tabs[1]}</span>
            </div>
            <div className="pw-demo-panel" aria-live={playing ? "off" : "polite"}>
              <div className="pw-demo-view" key={stage}>
                {stage === 0 && (
                  <div className="pw-demo-feed">
                    {t.transcript.map(([who, text], index) => (
                      <div
                        key={index}
                        className={`pw-demo-line${index === 2 ? " is-live" : ""}`}
                      >
                        <span className="pw-demo-who">
                          <DemoGlyph name={index === 1 ? "mic" : "audio"} size={12} />
                          {who}
                          <small>{index === 1 ? t.microphone : t.systemAudio}</small>
                        </span>
                        <p>
                          {text}
                          {index === 2 && (
                            <span className="pw-demo-wave">
                              {Array.from({ length: 7 }, (_, bar) => (
                                <i key={bar} style={{ animationDelay: `${bar * 90}ms` }} />
                              ))}
                            </span>
                          )}
                        </p>
                      </div>
                    ))}
                    <div className="pw-demo-context">
                      <span>{t.context}</span>
                      <div>
                        {t.contextItems.map((item, index) => (
                          <b key={item}>
                            <DemoGlyph name={index === 0 ? "audio" : "camera"} size={13} />
                            {item}
                            <DemoGlyph name="check" size={12} />
                          </b>
                        ))}
                      </div>
                    </div>
                  </div>
                )}

                {stage === 1 && (
                  <div className="pw-demo-answer">
                    <span className="pw-demo-kicker">
                      <DemoGlyph name="spark" size={13} />
                      {t.kicker}
                    </span>
                    <h4>{t.responseTitle}</h4>
                    <p>{t.responseBody}</p>
                    <div className="pw-demo-code" aria-label={t.codeLabel}>
                      <div>
                        <span>solution.py</span>
                        <span>PYTHON</span>
                      </div>
                      <pre>
                        <code>
                          {answerCode.map((line, index) => (
                            <span key={index}>
                              <i aria-hidden="true">{index + 1}</i>
                              {line}
                            </span>
                          ))}
                        </code>
                      </pre>
                    </div>
                    <div className="pw-demo-chips">
                      {t.complexity.map((item) => (
                        <span key={item}>{item}</span>
                      ))}
                    </div>
                  </div>
                )}

                {stage === 2 && (
                  <div className="pw-demo-answer">
                    <div className="pw-demo-question">
                      <span>
                        <DemoGlyph name="audio" size={12} />
                        {t.interviewer} · {t.systemAudio}
                      </span>
                      <p>{t.followupQuestion}</p>
                    </div>
                    <h4>{t.followupTitle}</h4>
                    <p>{t.followupBody}</p>
                    <div className="pw-demo-chips">
                      {t.complexity.map((item) => (
                        <span key={item}>{item}</span>
                      ))}
                    </div>
                    <div className="pw-demo-tests">
                      <span>{t.tests}</span>
                      {testCases.map(([call, result]) => (
                        <code key={call}>
                          <DemoGlyph name="check" size={12} />
                          {call}
                          <b>{result}</b>
                        </code>
                      ))}
                    </div>
                    <div className="pw-demo-note">
                      <DemoGlyph name="mic" size={12} />
                      {t.meNote}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </section>
        </div>
      </div>
      <figcaption id={captionId}>{t.caption}</figcaption>
    </figure>
  );
}
