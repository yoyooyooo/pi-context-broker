export const title = "Admit one local catalog at the next independent request"
const faults = s => [
  (s.model !== s.commands || s.commands !== s.completion) && "Native surfaces disagree",
  s.scenario === "active" && s.model !== 1 && "Activity changed catalog",
  s.scenario === "overlap" && s.model !== 1 && "Overlapping preflight changed catalog",
  !s.publicationValid && "Retired owner published",
  s.acceptedExpired && "Expired candidate accepted",
  JSON.stringify(s.pins) !== JSON.stringify(s.acceptedPins) && "Menu acquired pins",
  s.stage === "done" && s.held && "Retired candidate remains held",
].filter(Boolean)
export const state = ({s}) => {
  const bad = faults(s)
  return [bad.length ? "Violation: " + bad.join("; ") : s.stage,
    "Service V" + s.service + "; native V" + s.model + "; candidate V" + s.candidate,
    s.scenario + (s.expired ? "; expired" : "") + (s.held ? "; reserved" : "")]
}
export const step = action => ({ServicePublish:"Service publishes V2",AgentEnd:"Pi ends a run before activity settles",
  BeginReservation:"Check independent input and reserve",RetireOwner:"Retire the local publication owner",
  ReturnReservation:"Local reservation returns",ExpireReservation:"Candidate expires",PublishNative:"Publish one native registry",
  FinishIntent:"Release idle or handled candidate",CommitRequest:"Commit accepted request references",
  Complete:"Complete the request",Done:"Retain the completed outcome"})[action] ?? action
export const group = ({s}) => faults(s).length ? "violation" : s.accepted ? "accepted" : s.held ? "reserved" : "idle"
export const colors = {violation:"pink",accepted:"teal",reserved:"orange",idle:"blue"}
