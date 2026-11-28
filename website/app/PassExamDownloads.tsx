const downloads = [
  { platform: "mac-arm64", zh: "macOS（Apple 芯片）", en: "macOS (Apple silicon)" },
  { platform: "mac-x64", zh: "macOS（Intel）", en: "macOS (Intel)" },
  { platform: "windows-x64", zh: "Windows（x64）", en: "Windows (x64)" },
] as const;

export function PassExamDownloads({ locale, basePath }: { locale: "zh" | "en"; basePath: string }) {
  return <div className="px-actions px-downloads" role="group" aria-label={locale === "zh" ? "下载 PassExam" : "Download PassExam"}>
    {downloads.map(({ platform, ...labels }) => (
      <a className="button button-secondary" key={platform} href={`${basePath}/download/${platform}`} download>
        {locale === "zh" ? "下载" : "Download"} {labels[locale]}
      </a>
    ))}
  </div>;
}
