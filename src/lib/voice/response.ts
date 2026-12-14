/** Voice identity is a product promise, so answer direct identity questions
 * deterministically instead of letting a small model claim its own provider. */
export function isQorvynaIdentityQuestion(text: string): boolean {
  return /(?:\bwho\s+are\s+you\b|\bwhat(?:'s|\s+is)?\s+(?:your|ur)\s+name\b|\bidentify\s+yourself\b|\bwho\s+am\s+i\s+speaking\s+to\b|তুমি\s+কে|আপনি\s+কে|তোমার\s+নাম\s+কি|আপনার\s+নাম\s+কি|নিজের\s+পরিচয়\s+দাও|নিজের\s+পরিচয়\s+দাও)/iu.test(text);
}

/** Drop an unsolicited model/provider self-introduction from spoken output. */
export function removeVoiceModelIntroduction(text: string): string {
  return text.trim().replace(/^(?:(?:as an? ai(?: language)? model|i am (?:an? )?(?:large language model|language model|ai assistant|gemma|gemini|google|ollama)|i['’]m (?:an? )?(?:ai assistant|gemma|gemini|google|ollama)|আমি\s+(?:একটি?\s+)?(?:বৃহৎ\s+ভাষা\s+মডেল|ভাষা\s+মডেল|গুগল(?:ের)?\s+মডেল)[^.!?।?]*)(?:[^.!?।]*[.!?।]+\s*|$))+/iu, "").trim();
}
