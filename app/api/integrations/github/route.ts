import { NO_STORE, requireAuth } from "@/lib/auth";

export const dynamic = "force-dynamic";

const GH_USER = "akn101";
const GH_TIMEOUT_MS = 6000;

type CIState = "SUCCESS" | "FAILURE" | "ERROR" | "PENDING" | null;

interface GQLPRNode {
  title: string;
  url: string;
  createdAt: string;
  repository: { name: string; owner: { login: string } };
  commits?: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] };
}
interface GQLRepoNode {
  nameWithOwner: string;
  url: string;
  pushedAt: string;
  defaultBranchRef: { target: { statusCheckRollup: { state: string } | null } | null } | null;
}
interface GQLIssueNode {
  title: string;
  url: string;
  createdAt: string;
  repository: { name: string; owner: { login: string } };
}

async function graphql<T>(token: string, query: string): Promise<T | null> {
  try {
    const res = await fetch("https://api.github.com/graphql", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query }),
      signal: AbortSignal.timeout(GH_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const json = await res.json();
    return (json?.data ?? null) as T | null;
  } catch {
    return null;
  }
}

export async function GET() {
  const denied = await requireAuth();
  if (denied) return denied;

  const token = process.env.GITHUB_TOKEN?.trim() ?? "";
  if (!token) {
    return Response.json(
      { prs: [], reviews: [], issues: [], repos: [] },
      { headers: NO_STORE }
    );
  }

  const query = `{
    myPRs: search(query: "is:pr is:open author:${GH_USER} org:auracarehq org:auracare-org org:akn101", type: ISSUE, first: 8) {
      nodes {
        ... on PullRequest {
          title url createdAt
          repository { name owner { login } }
          commits(last: 1) {
            nodes { commit { statusCheckRollup { state } } }
          }
        }
      }
    }
    reviews: search(query: "is:pr is:open review-requested:${GH_USER} org:auracarehq org:auracare-org org:akn101", type: ISSUE, first: 5) {
      nodes {
        ... on PullRequest {
          title url createdAt
          repository { name owner { login } }
        }
      }
    }
    issues: search(query: "is:issue is:open assignee:${GH_USER} org:auracarehq org:auracare-org org:akn101 -label:ci -label:automated", type: ISSUE, first: 8) {
      nodes {
        ... on Issue {
          title url createdAt
          repository { name owner { login } }
        }
      }
    }
  }`;

  const reposQuery = `{
    viewer {
      repositoriesContributedTo(
        first: 10
        includeUserRepositories: true
        contributionTypes: [COMMIT, PULL_REQUEST]
        orderBy: { field: PUSHED_AT, direction: DESC }
      ) {
        nodes {
          nameWithOwner url pushedAt
          defaultBranchRef { target { ... on Commit { statusCheckRollup { state } } } }
        }
      }
    }
    org1: organization(login: "auracarehq") {
      repositories(first: 20, orderBy: { field: PUSHED_AT, direction: DESC }) {
        nodes {
          nameWithOwner url pushedAt
          defaultBranchRef { target { ... on Commit { statusCheckRollup { state } } } }
        }
      }
    }
    org2: organization(login: "auracare-org") {
      repositories(first: 20, orderBy: { field: PUSHED_AT, direction: DESC }) {
        nodes {
          nameWithOwner url pushedAt
          defaultBranchRef { target { ... on Commit { statusCheckRollup { state } } } }
        }
      }
    }
  }`;

  const [gql, reposGql] = await Promise.all([
    graphql<{
      myPRs: { nodes: GQLPRNode[] };
      reviews: { nodes: GQLPRNode[] };
      issues: { nodes: GQLIssueNode[] };
    }>(token, query),
    graphql<{
      viewer: { repositoriesContributedTo: { nodes: GQLRepoNode[] } };
      org1: { repositories: { nodes: GQLRepoNode[] } } | null;
      org2: { repositories: { nodes: GQLRepoNode[] } } | null;
    }>(token, reposQuery),
  ]);

  if (!gql && !reposGql) {
    return Response.json(
      { prs: [], reviews: [], issues: [], repos: [], error: "upstream_failed" },
      { status: 502, headers: NO_STORE }
    );
  }

  const isValidItem = (n: GQLPRNode | GQLIssueNode | null | undefined): n is GQLPRNode | GQLIssueNode =>
    Boolean(n && n.title && n.url && n.repository?.name && n.repository?.owner?.login);

  const prs = (gql?.myPRs?.nodes ?? [])
    .filter((n): n is GQLPRNode => isValidItem(n))
    .map((n) => ({
      title: n.title,
      url: n.url,
      repo: n.repository.name,
      owner: n.repository.owner.login,
      createdAt: n.createdAt ?? "",
      ci: (n.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state ?? null) as CIState,
    }));

  const reviews = (gql?.reviews?.nodes ?? [])
    .filter((n): n is GQLPRNode => isValidItem(n))
    .map((n) => ({
      title: n.title,
      url: n.url,
      repo: n.repository.name,
      owner: n.repository.owner.login,
      createdAt: n.createdAt ?? "",
      ci: null as CIState,
    }));

  const ciTitlePattern = /^(run (cancelled|failed|succeeded)|deploy|build)/i;
  const issues = (gql?.issues?.nodes ?? [])
    .filter((n): n is GQLIssueNode => isValidItem(n) && !ciTitlePattern.test(n.title))
    .map((n) => ({
      title: n.title,
      url: n.url,
      repo: n.repository.name,
      owner: n.repository.owner.login,
      createdAt: n.createdAt ?? "",
      ci: null as CIState,
    }));

  const repoNodes: GQLRepoNode[] = [
    ...(reposGql?.viewer?.repositoriesContributedTo?.nodes ?? []),
    ...(reposGql?.org1?.repositories?.nodes ?? []),
    ...(reposGql?.org2?.repositories?.nodes ?? []),
  ].filter(
    (r): r is GQLRepoNode =>
      Boolean(r && r.url && r.nameWithOwner && r.nameWithOwner.includes("/"))
  );

  // Deduplicate by URL, keep latest pushedAt, sort descending
  const repoMap = new Map<string, GQLRepoNode>();
  for (const r of repoNodes) {
    const existing = repoMap.get(r.url);
    if (!existing || (r.pushedAt ?? "") > (existing.pushedAt ?? "")) repoMap.set(r.url, r);
  }
  const repos = [...repoMap.values()]
    .sort((a, b) => (b.pushedAt ?? "").localeCompare(a.pushedAt ?? ""))
    .slice(0, 6)
    .map((r) => {
      const [owner, name] = r.nameWithOwner.split("/");
      const ci = (r.defaultBranchRef?.target?.statusCheckRollup?.state ?? null) as CIState;
      return { name, owner, url: r.url, pushedAt: r.pushedAt ?? "", ci };
    });

  return Response.json({ prs, reviews, issues, repos }, { headers: NO_STORE });
}
