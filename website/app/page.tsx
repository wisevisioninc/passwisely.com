import type { Metadata } from "next";
import { getSiteProduct } from "@/lib/site-product";
import { PassWiselySite } from "./PassWiselySite";

export const metadata: Metadata = getSiteProduct() === "passexam" ? {
  title: "PassExam",
  description: "Review questions and reference answers from your authorized practice sessions.",
} : {
  title: "PassWisely — AI Interview Copilot",
  description:
    "Capture interview questions, reason clearly, and prepare stronger answers with a private cross-platform AI desktop copilot.",
};

export default function Home() {
  return <PassWiselySite product={getSiteProduct()} />;
}
