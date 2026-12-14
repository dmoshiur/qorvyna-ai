import { describe, expect, it } from "vitest";
import { isQorvynaIdentityQuestion, removeVoiceModelIntroduction } from "@/lib/voice/response";

describe("QORVYNA voice identity", () => {
  it("recognizes direct identity questions in English and Bangla", () => {
    expect(isQorvynaIdentityQuestion("Who are you?" )).toBe(true);
    expect(isQorvynaIdentityQuestion("what ur name" )).toBe(true);
    expect(isQorvynaIdentityQuestion("what your name?" )).toBe(true);
    expect(isQorvynaIdentityQuestion("তুমি কে?" )).toBe(true);
    expect(isQorvynaIdentityQuestion("Explain photosynthesis" )).toBe(false);
  });

  it("removes an unsolicited model self-introduction but keeps the answer", () => {
    expect(removeVoiceModelIntroduction("I am a large language model. Photosynthesis uses light."))
      .toBe("Photosynthesis uses light.");
    expect(removeVoiceModelIntroduction("আমি একটি বৃহৎ ভাষা মডেল, গুগল দ্বারা প্রশিক্ষিত। সালোকসংশ্লেষে আলো লাগে।"))
      .toBe("সালোকসংশ্লেষে আলো লাগে।");
  });
});
