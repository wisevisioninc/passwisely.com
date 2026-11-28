import type { NextConfig } from "next";
import { PASSEXAM_BASE_PATH } from "../shared/passexam-paths";

const nextConfig: NextConfig = process.env.PASSEXAM_BUILD === "1"
  ? { basePath: PASSEXAM_BASE_PATH }
  : {};

export default nextConfig;
