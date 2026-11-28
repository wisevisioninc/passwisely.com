import { adminRpc } from "@/lib/supabase";

export interface PassExamResult {
  id: string;
  questionMarkdown: string;
  answerMarkdown: string;
  createdAt: string;
}

type QuestionClaim =
  | { state: "claimed"; id: string; claimToken: string }
  | { state: "ready"; result: PassExamResult }
  | { state: "busy" };

export const passExamStore = {
  lookupImage(userId: string, imageHash: string) {
    return adminRpc<{ result: PassExamResult | null } | null>("passexam_lookup_image", {
      p_user_id: userId,
      p_image_hash: imageHash,
    });
  },

  claimQuestion(userId: string, questionHash: string, questionMarkdown: string) {
    return adminRpc<QuestionClaim>("passexam_claim_question", {
      p_user_id: userId,
      p_question_hash: questionHash,
      p_question_markdown: questionMarkdown,
    });
  },

  async finishQuestion(userId: string, id: string, claimToken: string, answerMarkdown: string) {
    const result = await adminRpc<PassExamResult | null>("passexam_finish_question", {
      p_user_id: userId,
      p_result_id: id,
      p_claim_token: claimToken,
      p_answer_markdown: answerMarkdown,
    });
    if (!result) throw new Error("The PassExam question claim is no longer active.");
    return result;
  },

  async releaseQuestion(userId: string, id: string, claimToken: string) {
    await adminRpc<null>("passexam_release_question", {
      p_user_id: userId,
      p_result_id: id,
      p_claim_token: claimToken,
    });
  },

  async rememberImage(userId: string, imageHash: string, resultId: string | null) {
    await adminRpc<null>("passexam_remember_image", {
      p_user_id: userId,
      p_image_hash: imageHash,
      p_result_id: resultId,
    });
  },

  listResults(userId: string) {
    return adminRpc<PassExamResult[]>("passexam_list_results", { p_user_id: userId });
  },

  listResultsPage(userId: string, before?: { createdAt: string; id: string }) {
    return adminRpc<PassExamResult[]>("passexam_list_results_page", {
      p_user_id: userId,
      ...(before ? { p_before_created_at: before.createdAt, p_before_id: before.id } : {}),
    });
  },
};
