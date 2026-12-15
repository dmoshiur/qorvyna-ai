# QORVYNA — AI Builders Congress 3-minute video pitch

## Submission alignment

CloudCamp's submission policy calls for a 3-minute pitch that covers the problem and target users, AI-driven solution, a real demo or system walkthrough, models/tools/RAG/data/workflow, impact/KPIs and next steps. It also calls for Bangla/localization and prohibits fabricated demos or results. This plan is designed around those requirements.

- **Title:** From Prompt to Proof
- **Format:** 16:9, 1920×1080, 3:00 maximum
- **Language:** Bangla voiceover, concise English subtitles; keep product UI labels in their original language.
- **Visual direction:** CloudCamp's event page uses a near-black/navy frame, deep green field, strong uppercase headlines, fine orbital/grid lines and restrained emerald highlights. Use that visual rhythm as a reference only. Retain QORVYNA's own logo and cyan/blue/violet accents; do not use CloudCamp's logo or imply endorsement.
- **Editing:** Screen-first, precise cuts, short callouts, restrained transitions and quiet instrumental bed under narration. Keep subtitles inside mobile-safe margins. No stock people, fake dashboards, fabricated KPIs or AI-generated screenshots of product UI.

## Reference video review and recut decision

The linked earlier QORVYNA video is a **format reference**, not the final submission cut. Its useful structure is a short Bangla voiceover over real product screens: open Chat, send a prompt, show the response, switch to the builder, and show the resulting project. Keep that direct, understandable walkthrough style. Replace its old host and older UI with the current `qorvyna.online` experience and the latest verified features. The current motion-graphics-heavy export is also only a review draft; it does not replace a current end-to-end product walkthrough.

### What the updated recording should show

1. **Current Chat:** On `qorvyna.online`, submit one short Bangla prompt and show its real answer. On 14 Dec 2026, a live prompt asking for a concise website pre-publish checklist received a relevant Bangla answer in about 1.1 seconds. Re-record the response on the recording day; do not present that point-in-time latency as a general benchmark.
2. **Current Agent Builder:** Show one fresh, small build request from prompt through plan, changed files, build, validation and preview. Keep the same run on screen. Only include a successful result after the preview opens independently in a second session. The most recently inspected run was blocked by `PROJECT_REVISION_CONFLICT`, so no successful build or published site is currently evidenced in this cut.
3. **Latest operations/integrations:** Show AgentOps trace and connected-app/MCP screens only for actions that complete successfully in the current deployment. Keep secrets, personal account details and unrelated chat history out of frame. Label estimates as estimates and do not describe registered/available connectors as already authenticated or used.
4. **Close:** State the real current product boundary and the next validation measures. Do not add invented users, ROI, token savings, build success rate, or uptime numbers.

The older video alone is not sufficient if it shows the prior interface. The submission should show the latest interface, but “latest” means the actual live, verified product—not a mock screen or a feature that is merely planned. If Builder still fails during capture, show the real failure and recovery behavior or omit the success claim; do not substitute a fabricated preview.

## 180-second narration and scene plan

### 00:00–00:23 — The problem

**Voiceover (Bangla):**
AI এখন উত্তর দিতে পারে। কিন্তু একটি idea থেকে কাজ করা software বানানো, কাজের প্রতিটি ধাপ বোঝা, আর ভুল হলে নিরাপদে থামানো—এই পুরো পথটি এখনো অনেক builder-এর জন্য ছড়িয়ে-ছিটিয়ে থাকে। QORVYNA এই পথটাকে এক জায়গায় আনার চেষ্টা।

**Picture:** Black-to-deep-green opening; QORVYNA logo resolves from a simple orbit line. Cut to a real, clean Chat screen. On-screen: `ONE REQUEST. A WORKFLOW YOU CAN INSPECT.`

**Required evidence:** Use the genuine QORVYNA logo and current interface. Do not use CloudCamp branding.

### 00:23–00:43 — Chat, in the user's language

**Voiceover (Bangla):**
শুরুটা Chat থেকে। ব্যবহারকারী বাংলায় বা ইংরেজিতে প্রশ্ন করতে পারেন, আর QORVYNA কথোপকথনের context ধরে উত্তর দেয়। এখানে শুধু উত্তর নয়—একই কাজের জায়গা থেকে user Agent mode ও project tools-এ যেতে পারেন।

**Picture:** Capture a short, real Bangla prompt and its completed response. Then show the Chat/Agent switch and the Models menu briefly. Do not show private history, email, account avatar, browser profile, or credentials.

**On-screen:** `CHAT · BANGLA + ENGLISH` / `ONE WORKSPACE`

**Required evidence:** A successful response from the live system; no pre-written answer pasted to look live.

### 00:43–01:15 — Agent Builder workflow

**Voiceover (Bangla):**
কাজটি যদি website বা project বানানো হয়, Agent Builder request-টিকে build workflow-তে নেয়। পরিকল্পনা, file changes, dependency check, build ও validation—প্রতিটি ধাপের status দেখা যায়। Preview বা published link কেবল তখনই দেখাব, যখন এই run সত্যিই successful এবং link অন্য browser session থেকেও খোলে।

**Picture:** Record one fresh, small, non-sensitive build request. Show the actual plan → file list/diff → build → validation → working preview. Keep the recording on the same run so viewers can follow cause and result.

**On-screen:** `PROMPT → PLAN → FILES → BUILD → VERIFIED PREVIEW`

**Hard stop:** The currently inspected public chat's visible Builder run ended in `PROJECT_REVISION_CONFLICT`; the visible AgentOps list also has long-running build records. Do not use those as a success story. Re-record this scene only after a fresh run finishes successfully and its preview is verified. If it does not pass, use a truthful failure-and-recovery walkthrough or omit a success claim.

### 01:15–01:43 — AgentOps, the evidence layer

**Voiceover (Bangla):**
AgentOps execution-কে অদৃশ্য থাকতে দেয় না। এখানে completed run-এর outcome, model step, token count, latency, estimated cost, tool calls, retry ও circuit status দেখা যায়। খরচ estimate হলে সেটিকে estimate হিসেবেই দেখানো হয়। Run ব্যর্থ হলে সেটিও history-তে থাকে—সফল বলে সাজানো হয় না।

**Picture:** Show AgentOps Control Center, then select a completed successful run and show its timeline. Frame the selected run, not unrelated user IDs or unnecessary aggregate metrics. Show one actual status/trace and the estimate label. If demonstrating pause, cancel, approval, export or an external integration, first verify that exact action succeeds in the current deployment.

**On-screen:** `TRACE THE RUN` / `OUTCOME · MODEL · TOKENS · LATENCY · COST ESTIMATE`

**Required evidence:** Use a real completed trace. Redact user identifiers and do not claim the dashboard's sample totals represent a benchmark.

### 01:43–02:08 — How it works, and its limits

**Voiceover (Bangla):**
ভেতরে model routing-এর সঙ্গে bounded context ও rolling summary ব্যবহার হয়। Retrieval বর্তমানে lexical search এবং source metadata-র graph expansion-ভিত্তিক; এটিকে vector search বলা হচ্ছে না। Tool permission ও approval application-এর gateway-তে যাচাই হয়—model নিজে permission দিতে পারে না। Optional integration-এর status আলাদা করে দেখানো হয়; configured না হলে সেটিকে live বলা হয় না।

**Picture:** Use a clean animated, accurate diagram: `User → Chat/Agent → configured model route → permissioned tool gateway → output + AgentOps trace`. Add small labels `context budget` and `approval gate`. Do not show secrets or imply unverified MCP/n8n actions.

**On-screen:** `BOUNDED CONTEXT` · `PERMISSION CHECKS` · `VISIBLE RUN HISTORY`

### 02:08–02:28 — Outcome and next step

**Voiceover (Bangla):**
QORVYNA-র লক্ষ্য শুধু AI-কে উত্তর দিতে বলা নয়—builder-কে কাজ শুরু, অগ্রগতি দেখা, এবং ফলাফল যাচাই করার একটি পরিষ্কার পথ দেওয়া। পরের ধাপে আমরা task completion, build success rate, median latency এবং cost per task মাপব; baseline ছাড়া কোনো উন্নতির সংখ্যা দাবি করব না। QORVYNA—একটি prompt থেকে এমন ফল, যা দেখা, নিয়ন্ত্রণ ও উন্নত করা যায়।

**Picture in current cut:** Show next-step measurement categories and QORVYNA logo. Do not imply measured outcomes or a verified generated-site preview. Replace this with a real preview only after it is built and independently checked.

## Recording gate checklist

- [ ] Fresh Builder run succeeds; all generated files are visible and build/validation pass.
- [ ] Preview/published URL opens in a second browser session; it is not localhost.
- [ ] Chat response is real, complete and in the requested language.
- [ ] AgentOps selected run is completed/successful; shown metrics are from that run and estimate labels remain visible.
- [ ] No stuck run, failed build, private chat, email, account identifier, API key, OAuth secret, or personal browser data is visible.
- [ ] Any MCP/Activepieces/n8n/GitHub integration is shown only after the exact demonstrated action completes successfully; otherwise omit it.
- [x] Bengali narration and synced English subtitles are included. The final narration measures 2:27.70, within the 3-minute maximum.
- [x] Exported H.264 MP4, 1920×1080, 30 fps, AAC audio. Container metadata confirms 147.70 seconds, 30 fps, and stereo 48 kHz audio; sample frames were reviewed for sync/layout.
- [ ] A fresh Agent Builder run succeeds, with a preview independently opened in another session. The current Builder portion is a workflow/docs walkthrough, not a successful generated-site demo.

## Current exported cut

The current file is `F:\qorvyna-ai\work\submission-video\exports\qorvyna-congress-pitch.mp4`; English subtitles are in `F:\qorvyna-ai\work\submission-video\qorvyna-en.srt`. It is a reviewable draft, not the final current-product demo: it is more motion-graphics/docs-heavy than the linked screen-recording reference, and it does not prove a successful end-to-end build. Recut it in the screen-first format above using fresh current captures. Replace the Builder walkthrough only after a genuine successful build and separate-session preview check.

## Claims intentionally excluded

No unsupported user count, time saved, token-savings percentage, accuracy uplift, ROI, production SLA, unlimited capacity, vector database, full GraphRAG, or successful build/deployment is claimed. Add a measured number only after recording its source, period and calculation method.

## 14 Dec direct-footage update

The user explicitly requires direct product video instead of picture-based scenes. A silent 77.97-second H.264 preview has been assembled at `F:\\qorvyna-ai\\work\\submission-video\\exports\\qorvyna-live-update-footage.mp4`. It contains genuine screen recordings of the current QORVYNA Chat and AgentOps interfaces only; it uses no still-image slides or generated product UI. It is a preview, not a complete three-minute narrated submission, and it does not show a successful Builder result.

During an earlier Builder capture, the instruction said to stop at preview and not publish. The product nevertheless displayed “Published successfully” for a Paper Nest sample and exposed `https://paper.thamjj13.top/`, while its response claimed nothing had been published; the URL returned Cloudflare 502 during that capture. On 15 Dec, the same public site and its actual `styles.css`, `app.js`, and hero image returned HTTP 200. Release v11 now makes local website detection select the runtime without publishing: only an explicit publish action can publish. Its regression check and 66 focused build/publish tests pass. Release v12 documents this boundary on the public Projects guide. The old run remains invalid as evidence of the corrected behavior. Record a fresh preview-only run and verify its preview before showing the Builder workflow as successful. The directly recorded live Chat and AgentOps footage is available; a successful, safely controlled Builder walkthrough remains unverified.

The previous 2:27.70 motion-graphics export and its narrated script remain review material only. Do not call the direct-footage preview “final” until it has a real-time Bangla narration, current Builder footage that obeys preview/publish controls, a verified public or preview URL, and a full edit within the 3-minute limit. Keep every scene as screen-recorded video; do not substitute still screenshots for product footage.

## Official references

- Submission rules: https://cloudcampbd.com/events/ai-builders-congress/policies/submission
- AI usage & provenance: https://cloudcampbd.com/events/ai-builders-congress/policies/ai-usage
- Congress page / visual reference: https://cloudcampbd.com/ai-builders-congress
