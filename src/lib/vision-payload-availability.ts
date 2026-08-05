export function visionPayloadReportsUnavailable(value: unknown) {
  let evidence: string;
  try {
    evidence = JSON.stringify(value);
  } catch {
    return true;
  }
  return /image[^\n]{0,100}(?:unavailable|not available)|inspection unavailable|cannot (?:inspect|access|view)[^\n]{0,120}(?:image|visual)|unable to (?:inspect|access|view)[^\n]{0,120}(?:image|visual)|without direct visual inspection|pixels (?:were|are) not (?:available|provided)/i
    .test(evidence);
}
