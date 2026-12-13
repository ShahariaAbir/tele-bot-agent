const COMPLEX_PATTERNS = [
  /\b(build|develop|implement|create|design|research|investigate|compare|audit|analy[sz]e|prepare|write|migrate|refactor|launch)\b/i,
  /\b(step[- ]by[- ]step|end[- ]to[- ]end|full project|complete project|over the next|keep checking|monitor until|every day|every week)\b/i,
];
const SIMPLE_PATTERNS = [/^(hi|hello|hey|thanks|thank you|ok|okay|good morning|good night)[!. ]*$/i];

export function classifyRequestMode(text) {
  const value = String(text || "").trim();
  if (!value || SIMPLE_PATTERNS.some(pattern => pattern.test(value))) return { mode: "direct", confidence: 0.99, reasons: ["short conversational message"] };
  const stageSignals = (value.match(/\b(and then|after that|also|step|phase|part \d|first|second|finally|then)\b/gi) || []).length;
  const longRequest = value.length > 420;
  const actionSignal = COMPLEX_PATTERNS.some(pattern => pattern.test(value));
  const persistentSignal = /\b(continue|ongoing|regularly|recurring|until|monitor|track|automate|background|schedule)\b/i.test(value);
  const substantialBuild = /\b(build|develop|implement|refactor|migrate|launch)\b/i.test(value) && value.length > 45;
  if (substantialBuild || (actionSignal && (stageSignals > 0 || longRequest || persistentSignal)) || (persistentSignal && longRequest)) {
    return { mode: "background_candidate", confidence: 0.82, reasons: ["multi-stage or persistent-work indicators"] };
  }
  if (actionSignal || persistentSignal) return { mode: "tool_or_direct", confidence: 0.62, reasons: ["action request; assess whether it truly needs multiple stages"] };
  return { mode: "direct", confidence: 0.75, reasons: ["no strong multi-stage indicators"] };
}
