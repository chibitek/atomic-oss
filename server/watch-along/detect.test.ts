import { describe, expect, it } from "vitest";

import { DetectionSet, detectInMetadata, detectInSegments, detectInText, isClaimLike, isNumberClaim, normalizeUrl } from "./detect.ts";

const values = (text: string, kind: string) => detectInText(text).filter((item) => item.kind === kind).map((item) => item.value);

describe("GitHub repos", () => {
  it("finds written repo URLs and normalizes them", () => {
    expect(values("Clone https://github.com/Acme/Agent-Kit.git, or see github.com/acme/agent-kit/tree/main.", "github-repo"))
      .toEqual(["acme/agent-kit", "acme/agent-kit"]);
  });

  it("finds a repo said aloud", () => {
    expect(values("it's at github dot com slash acme slash agent-kit if you want it", "github-repo")).toEqual(["acme/agent-kit"]);
  });

  it("does not call GitHub pages repos, and does not double them as URLs", () => {
    expect(values("see github.com/features/actions and github.com/acme", "github-repo")).toEqual([]);
    expect(values("https://github.com/acme/agent-kit", "url")).toEqual([]);
  });
});

describe("URLs", () => {
  it("finds written, bare and spoken URLs", () => {
    expect(values("Docs at https://Docs.Example.com/start/ and www.agentkit.dev/pricing.", "url")).toEqual(["docs.example.com/start", "agentkit.dev/pricing"]);
    expect(values("go to agentkit dot io, or example dot dev", "url")).toEqual(["agentkit.io", "example.dev"]);
  });

  it("skips email addresses and file names", () => {
    expect(values("write to team@example.com about index.js", "url")).toEqual([]);
  });

  it("normalizes scheme, www and trailing slashes", () => {
    expect(normalizeUrl("HTTPS://www.Example.com/a/")).toBe("example.com/a");
    expect(normalizeUrl("localhost")).toBeNull();
  });
});

describe("commands", () => {
  it("finds install commands inside a sentence and stops at plain words", () => {
    expect(values("Just run npx agent-kit@1.2.0 init --yes and you are done.", "command")).toEqual(["npx agent-kit@1.2.0 init --yes"]);
    expect(values("Then pip install agentkit. Next, git clone https://github.com/acme/agent-kit", "command"))
      .toEqual(["pip install agentkit", "git clone https://github.com/acme/agent-kit"]);
  });

  it("counts curl only when piped to a shell, and sudo only before a known command", () => {
    expect(values("curl -fsSL https://get.example.sh | bash to install", "command")).toEqual(["curl -fsSL https://get.example.sh | bash"]);
    expect(values("curl the endpoint and look at the JSON", "command")).toEqual([]);
    expect(values("sudo npm install -g agentkit", "command")).toEqual(["sudo npm install -g agentkit"]);
    expect(values("sudo make me a sandwich", "command")).toEqual([]);
  });
});

describe("CVEs", () => {
  it("normalizes written and loosely spoken ids", () => {
    expect(values("cve-2024-3094 and CVE 2021 44228", "cve")).toEqual(["CVE-2024-3094", "CVE-2021-44228"]);
  });
});

describe("products", () => {
  it("finds dictionary products and aliases by their canonical name", () => {
    expect(values("We moved from Postgres to Supabase, then onto k8s.", "product")).toEqual(["PostgreSQL", "Supabase", "Kubernetes"]);
  });

  it("matches common-word names only as written", () => {
    expect(values("Install Cursor and use Slack.", "product")).toEqual(["Cursor", "Slack"]);
    expect(values("move the cursor and give it some slack", "product")).toEqual([]);
  });
});

describe("number claims", () => {
  it("finds a number said with a comparison or a promise", () => {
    expect(isNumberClaim("It cuts token cost by 90 percent")).toBe(true);
    expect(isNumberClaim("This is 10x faster than before")).toBe(true);
    expect(isNumberClaim("We started in 2019 with three people")).toBe(false);
    expect(values("Welcome back. It cuts token cost by 90 percent. Let's start.", "number-claim")).toEqual(["It cuts token cost by 90 percent."]);
  });

  it("calls claim words without numbers claim-like for quiet mode", () => {
    expect(isClaimLike("This always works")).toBe(true);
    expect(isClaimLike("Here is the setup")).toBe(false);
  });
});

describe("detectInSegments and DetectionSet", () => {
  it("stamps each detection with the time of its caption line, across line breaks", () => {
    const detections = detectInSegments([
      { startMs: 1_000, endMs: 4_000, text: "first run npx" },
      { startMs: 4_000, endMs: 8_000, text: "agent-kit init. It's on github.com/acme/agent-kit" },
    ]);
    expect(detections).toEqual([
      { kind: "command", value: "npx agent-kit init", atMs: 1_000, from: "transcript" },
      { kind: "github-repo", value: "acme/agent-kit", atMs: 4_000, from: "transcript" },
    ]);
  });

  it("A6: a repo said aloud and listed in the description is one chip", () => {
    const set = new DetectionSet();
    const first = set.add(detectInSegments([{ startMs: 65_000, endMs: 70_000, text: "github dot com slash acme slash agent-kit" }]));
    const again = set.add(detectInMetadata("Repo: https://github.com/Acme/agent-kit", "description"));
    expect(first).toHaveLength(1);
    expect(again).toEqual([]);
    expect(set.list()).toEqual([{ kind: "github-repo", value: "acme/agent-kit", atMs: 65_000, from: "transcript" }]);
  });

  it("treats the same claim with different punctuation as one item", () => {
    const set = new DetectionSet();
    set.add([{ kind: "number-claim", value: "Cuts cost by 90 percent.", atMs: 1, from: "transcript" }]);
    expect(set.add([{ kind: "number-claim", value: "cuts cost by 90 percent", atMs: 2, from: "transcript" }])).toEqual([]);
  });
});
