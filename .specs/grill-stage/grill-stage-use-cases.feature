Feature: Grill stage

  @case:UC-1 @story:US-1
  Rule: Run the interview into the specification
    Actor: Agent driving the session
    Boundary: The vendored skill and the specification tools
    Trigger: The owner starts a specification that will carry a process model
    Precondition: The specification exists and the stage is not complete
    Success: Terms and decisions are recorded through the tools and no file is created
    Step: open | Load the vendored interview skill
    Step: ask | Ask one blocking question at a time
    Step: record | Record each term and decision through the specification tools
    Branch: recorded | record | the term or decision was accepted | continue the interview | end
    Branch: refused | record | the tools are unavailable | stop and report, create no file | end
    ScenarioRef: recorded | SCEN-grill-vendored

  @case:UC-2 @story:US-2
  Rule: Refuse a write until the stage is complete
    Actor: Agent driving the session
    Boundary: The gate in the write dispatch
    Trigger: Any write to a specification whose stage is not complete
    Precondition: The gate can read the receipt and the artifacts
    Success: The write is refused with a package that names the state and the next call
    Step: classify | Read the receipt and the artifacts
    Step: report | Return the refusal package
    Step: resolve | Record the stage and retry the write
    Branch: complete | classify | the receipt matches and artifacts exist | admit the write | end
    Branch: stale | classify | artifacts changed after the receipt | refuse until rewritten | end
    ScenarioRef: complete | SCEN-grill-stale
