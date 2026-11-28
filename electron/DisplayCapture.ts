import { desktopCapturer, type Display } from "electron";
import type { ScreenshotStage } from "./screenshotFailure";

export function physicalDisplaySize(display: Display): Electron.Size {
  const scale = display.scaleFactor || 1;
  return {
    width: Math.max(1, Math.round(display.size.width * scale)),
    height: Math.max(1, Math.round(display.size.height * scale)),
  };
}

export async function captureDisplayThumbnail(
  display: Display,
  thumbnailSize: Electron.Size,
  failure: (stage: ScreenshotStage, cause: unknown) => Error,
): Promise<Electron.NativeImage> {
  let sources: Electron.DesktopCapturerSource[];
  try {
    sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize, fetchWindowIcons: false });
  } catch (error) {
    throw failure("screen-enumeration", error);
  }
  const source = sources.find(candidate => candidate.display_id === String(display.id));
  if (!source) throw failure("display-selection", `The selected display (${display.id}) was not returned by the capture backend. Verify it is connected.`);
  try {
    if (source.thumbnail.isEmpty()) throw new Error("The selected display returned an empty image.");
  } catch (error) {
    throw failure("thumbnail", error);
  }
  return source.thumbnail;
}
