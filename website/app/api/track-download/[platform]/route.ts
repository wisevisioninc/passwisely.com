import { adminRest } from "@/lib/supabase";
import { installerDownload } from "@/lib/installer-download";

export async function GET(
  _request: Request,
  context: { params: Promise<{ platform: string }> },
) {
  const { platform } = await context.params;
  const response = await installerDownload(platform, "GET");
  if (response.status !== 307) return response;

  await adminRest("download_events", {
    method: "POST",
    headers: { prefer: "return=minimal" },
    body: JSON.stringify({ platform, source: "website" }),
  }).catch(() => undefined);
  return response;
}

export async function HEAD(
  _request: Request,
  context: { params: Promise<{ platform: string }> },
) {
  return installerDownload((await context.params).platform, "HEAD");
}
