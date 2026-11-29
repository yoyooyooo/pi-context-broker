------------------------ MODULE LocalCatalogAdmission ------------------------
EXTENDS Naturals, FiniteSets
CONSTANT Defect
VARIABLE s
vars == <<s>>
Scenarios == {"ordinary", "idle", "handled", "late", "active", "overlap"}
Stages == {"start", "pending", "returned", "published", "accepted", "done"}

\* One consumer-side reservation, two service revisions, one owner retirement
\* and one expiry. Service publication is independent of native publication.
\* Active means a Pi activity has not settled, including after agent_end.
Init == \E scenario \in Scenarios :
  s = [scenario |-> scenario, stage |-> "start", service |-> 1,
       model |-> 1, commands |-> 1, completion |-> 1,
       active |-> scenario = "active", agentEnded |-> FALSE,
       preflights |-> IF scenario = "overlap" THEN 2 ELSE 1,
       owner |-> 1, ticket |-> 1, candidate |-> 1,
       held |-> FALSE, expired |-> FALSE, publicationValid |-> TRUE,
       accepted |-> FALSE, acceptedExpired |-> FALSE,
       pins |-> {}, acceptedPins |-> {}]

ServicePublish ==
  /\ s.service = 1
  /\ s' = [s EXCEPT !.service = 2]

AgentEnd ==
  /\ s.scenario = "active" /\ s.stage = "start" /\ ~s.agentEnded
  /\ s' = [s EXCEPT !.agentEnded = TRUE,
                    !.active = IF Defect = "activity" THEN FALSE ELSE @]

BeginReservation ==
  /\ s.stage = "start"
  /\ IF ~s.active /\ (s.preflights <= 1 \/ Defect = "overlap")
     THEN s' = [s EXCEPT !.stage = "pending", !.candidate = s.service,
                         !.ticket = s.owner]
     ELSE s' = [s EXCEPT !.stage = "done"]

RetireOwner ==
  /\ s.scenario = "late" /\ s.stage \in {"pending", "returned"}
  /\ s.owner = 1
  /\ s' = [s EXCEPT !.owner = 2]

ReturnReservation ==
  /\ s.stage = "pending"
  /\ s' = [s EXCEPT !.stage = "returned", !.held = TRUE]

ExpireReservation ==
  /\ s.stage \in {"returned", "published"} /\ ~s.expired
  /\ s' = [s EXCEPT !.expired = TRUE]

\* Replacing the loader array, rebuilding the model directory and completion
\* are one synchronous publication. No provider can observe a partial replace.
PublishNative ==
  /\ s.stage = "returned"
  /\ IF s.ticket = s.owner \/ Defect = "owner"
     THEN s' = [s EXCEPT !.stage = "published", !.model = s.candidate,
                   !.commands = IF Defect = "registry" THEN @ ELSE s.candidate,
                   !.completion = IF Defect = "registry" THEN @ ELSE s.candidate,
                   !.publicationValid = s.ticket = s.owner,
                   !.pins = IF Defect = "idle-pin" THEN @ \cup {s.candidate} ELSE @]
     ELSE s' = [s EXCEPT !.stage = "done",
                   !.held = IF Defect = "release" THEN @ ELSE FALSE]

\* Idle menus and input handled by another extension never acquire accepted
\* request pins. Only the actual accepted request can commit a live candidate.
FinishIntent ==
  /\ s.stage = "published" /\ s.scenario \in {"idle", "handled"}
  /\ s' = [s EXCEPT !.stage = "done", !.held = FALSE]

CommitRequest ==
  /\ s.stage = "published" /\ s.scenario \notin {"idle", "handled"}
  /\ IF s.expired /\ Defect # "expiry"
     THEN s' = [s EXCEPT !.stage = "done", !.held = FALSE]
     ELSE s' = [s EXCEPT !.stage = "accepted", !.held = FALSE,
                   !.accepted = TRUE, !.acceptedExpired = s.expired,
                   !.pins = @ \cup {s.candidate},
                   !.acceptedPins = @ \cup {s.candidate}]

Complete == /\ s.stage = "accepted" /\ s' = [s EXCEPT !.stage = "done"]
Done == /\ s.stage = "done" /\ UNCHANGED vars
Next == ServicePublish \/ AgentEnd \/ BeginReservation \/ RetireOwner
     \/ ReturnReservation \/ ExpireReservation \/ PublishNative \/ FinishIntent
     \/ CommitRequest \/ Complete \/ Done

TypeOK ==
  /\ s.scenario \in Scenarios /\ s.stage \in Stages
  /\ s.service \in 1..2 /\ s.model \in 1..2
  /\ s.commands \in 1..2 /\ s.completion \in 1..2
  /\ s.active \in BOOLEAN /\ s.agentEnded \in BOOLEAN /\ s.preflights \in 1..2
  /\ s.owner \in 1..2 /\ s.ticket \in 1..2 /\ s.candidate \in 1..2
  /\ s.held \in BOOLEAN /\ s.expired \in BOOLEAN
  /\ s.publicationValid \in BOOLEAN /\ s.accepted \in BOOLEAN
  /\ s.acceptedExpired \in BOOLEAN /\ s.pins \subseteq {1, 2}
  /\ s.acceptedPins \subseteq {1, 2}
SingleNativeCatalog == s.model = s.commands /\ s.commands = s.completion
ContinuationKeepsCatalog == s.scenario = "active" => s.model = 1
OverlappingPreflightKeepsCatalog == s.scenario = "overlap" => s.model = 1
PublicationUsesOwner == s.publicationValid
AcceptedReservationWasLive == ~s.acceptedExpired
NoSpeculativePins == s.pins = s.acceptedPins
RetiredCandidateReleased == s.stage = "done" => ~s.held
=============================================================================
