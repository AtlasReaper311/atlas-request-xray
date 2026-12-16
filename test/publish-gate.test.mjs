import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// The production job is allowed to start only for the explicit publish step.
// Expectations below are the current workflow, not a second copy of its if.

const source = readFileSync(
  new URL("../.github/workflows/deploy.yml", import.meta.url),
  "utf8",
);

const CONDITIONS = {
  "github.event_name == 'workflow_dispatch' || github.ref_name != 'main'": (event, ref) =>
    event === "workflow_dispatch" || ref !== "main",
  "github.event_name == 'workflow_dispatch'": (event) => event === "workflow_dispatch",
  "github.event_name == 'workflow_dispatch' && github.ref_name == 'main'": (event, ref) =>
    event === "workflow_dispatch" && ref === "main",
};

function starts(text, event, ref) {
  const jobsAt = text.indexOf("\njobs:\n");
  if (jobsAt < 0) {
    throw new Error("deploy workflow has no jobs block");
  }
  const trigger = text.slice(0, jobsAt);
  if (!new RegExp("^ {2}" + event + ":", "m").test(trigger)) {
    return false;
  }
  if (event === "push") {
    const start = trigger.search(/^ {2}push:/m);
    const rest = trigger.slice(start);
    const boundary = rest.slice(1).search(/\n {2}[a-z]/);
    const block = boundary < 0 ? rest : rest.slice(0, boundary + 1);
    const bracket = block.match(/branches:\s*\[([^\]]+)\]/);
    if (!bracket) {
      throw new Error("push trigger has no branch list");
    }
    const names = bracket[1].split(",").map((name) => name.trim().replace(/['"]/g, ""));
    if (!names.includes(ref)) {
      return false;
    }
  }
  const conditionMatch = text.slice(jobsAt).match(/\n {4}if: \$\{\{([^}]+)\}\}/);
  if (!conditionMatch) {
    return true;
  }
  const condition = conditionMatch[1].replace(/\s+/g, " ").trim().replaceAll('"', "'");
  const rule = CONDITIONS[condition];
  if (!rule) {
    throw new Error(`unrecognised publish condition: ${condition}`);
  }
  return rule(event, ref);
}

function usesPublishGate(text) {
  return (
    text.includes("require_publish_checks.py") ||
    text.includes("/.github/workflows/deploy-worker.yml@") ||
    text.includes("/.github/workflows/validate-static.yml@")
  );
}

const GATE_PIN = "d1b1b308301c1413788a201bbcc128e117495f8d";

function jobBlock(text, name) {
  const start = text.search(new RegExp("^ {2}" + name + ":", "m"));
  if (start < 0) {
    return "";
  }
  const rest = text.slice(start);
  const next = rest.slice(1).search(/\n {2}[a-z]/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

function allowsExplicitPublish(text) {
  const jobsAt = text.indexOf("\njobs:\n");
  const trigger = jobsAt < 0 ? "" : text.slice(0, jobsAt);
  const gate = jobBlock(text, "checks-passed");
  const deploy = jobBlock(text, "deploy");
  return (
    /^ {2}workflow_dispatch:/m.test(trigger) &&
    !/^ {2}push:/m.test(trigger) &&
    starts(text, "workflow_dispatch", "main") &&
    !starts(text, "push", "main") &&
    gate.includes("timeout-minutes: 35") &&
    gate.includes(`ref: ${GATE_PIN}`) &&
    gate.includes('ATLAS_PUBLISH_WAIT_SECONDS: "1800"') &&
    gate.includes("require_publish_checks.py") &&
    gate.includes("steps.decide.outputs.decision != 'publish'") &&
    deploy.includes("needs: [checks-passed]") &&
    deploy.includes(`validate-static.yml@${GATE_PIN}`) &&
    deploy.includes("caller_event: ${{ github.event_name }}")
  );
}

test("a valid production publish is allowed", () => {
  assert.equal(starts(source, "workflow_dispatch", "main"), true);
  assert.equal(usesPublishGate(source), true);
  assert.equal(allowsExplicitPublish(source), true);
});

test("an invalid publish is refused", () => {
  const withoutWait = source.replace('ATLAS_PUBLISH_WAIT_SECONDS: "1800"', "");
  assert.equal(allowsExplicitPublish(withoutWait), false);

  const oldPin = source.replaceAll(GATE_PIN, "c129326d68fcec0481eb475c4b101d6a3ffe7eb7");
  assert.equal(allowsExplicitPublish(oldPin), false);

  const shortTimeout = source.replace("timeout-minutes: 35", "timeout-minutes: 10");
  assert.equal(allowsExplicitPublish(shortTimeout), false);

  const pushTrigger = source.replace(
    "on:\n  workflow_dispatch:\n",
    "on:\n  push:\n    branches: [main]\n  workflow_dispatch:\n",
  );
  assert.equal(allowsExplicitPublish(pushTrigger), false);
  assert.equal(starts(source, "push", "main"), false);
});

test("a push to main is refused", () => {
  assert.equal(starts(source, "push", "main"), false);
});

test("any other main event is refused", () => {
  for (const event of ["pull_request", "workflow_run", "schedule"]) {
    assert.equal(starts(source, event, "main"), false, event);
  }
});

test("a push-to-main workflow is detected", () => {
  const invalid = [
    "on:",
    "  push:",
    "    branches: [main]",
    "jobs:",
    "  deploy:",
    "    uses: AtlasReaper311/atlas-infra/.github/workflows/deploy-worker.yml@example",
    "",
  ].join("\n");
  assert.equal(starts(invalid, "push", "main"), true);
  assert.equal(starts(source, "push", "main"), false);
});
