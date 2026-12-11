import { installerDownload } from "@/lib/installer-download";

type Context = { params: Promise<{ platform: string }> };

export async function GET(_request: Request, { params }: Context) {
  return installerDownload((await params).platform, "GET");
}

export async function HEAD(_request: Request, { params }: Context) {
  return installerDownload((await params).platform, "HEAD");
}
