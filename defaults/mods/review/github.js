// GitHub, read only: the person's token (the first line of
// ~/.config/herdr-app/github-token) and the questions asked with it. The app
// asks; agents get only what it shows them.
import { appHome, readTextFile } from "herdr";
import { shapeLists } from "./shape.js";

export const TOKEN_FILE = "github-token";
const API = "https://api.github.com";

// { token, api }, or null without a token. A second line names another API
// address: a test server, or GitHub Enterprise's.
export async function access() {
  const raw = await readTextFile(`${appHome()}/${TOKEN_FILE}`);
  const [token, api] = (raw ?? "").split("\n").map((line) => line.trim());
  return token ? { token, api: (api || API).replace(/\/+$/, "") } : null;
}

// Why GitHub didn't answer, for the person: `setup` when the token is the problem.
export class GitHubError extends Error {
  constructor(message, setup = false) {
    super(message);
    this.setup = setup;
  }
}

async function graphql(query, variables) {
  const to = await access();
  if (!to) throw new GitHubError("No token yet.", true);
  let response;
  try {
    response = await fetch(`${to.api}/graphql`, {
      method: "POST",
      headers: { Authorization: `Bearer ${to.token}`, "Content-Type": "application/json", "User-Agent": "herdr-app" },
      body: JSON.stringify({ query, variables }),
    });
  } catch (e) {
    throw new GitHubError(`GitHub can't be reached: ${e?.message ?? e}`);
  }
  if (response.status === 401) throw new GitHubError("GitHub refused the token: it is wrong, expired or revoked.", true);
  let body = null;
  try { body = await response.json(); } catch {}
  if (!response.ok) throw new GitHubError(body?.message ? `GitHub: ${body.message}` : `GitHub answered ${response.status}.`, response.status === 403);
  // A token that may not read some repo still answers for the others.
  if (!body?.data) throw new GitHubError(body?.errors?.[0]?.message ? `GitHub: ${body.errors[0].message}` : "GitHub sent no data.");
  return body.data;
}

const PULL = `
  number title url isDraft updatedAt reviewDecision headRefName baseRefName
  author { login }
  repository { nameWithOwner }
  headRepository { nameWithOwner }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
  reviewThreads(first: 100) { nodes { isResolved } }`;

const LISTS = `query {
  viewer { login }
  mine: search(query: "is:pr is:open archived:false author:@me", type: ISSUE, first: 50) { nodes { ... on PullRequest { ${PULL} } } }
  requested: search(query: "is:pr is:open archived:false review-requested:@me", type: ISSUE, first: 50) { nodes { ... on PullRequest { ${PULL} } } }
  reviewed: search(query: "is:pr is:open archived:false reviewed-by:@me -author:@me", type: ISSUE, first: 50) { nodes { ... on PullRequest { ${PULL} } } }
}`;

// The person's open pull requests: { login, mine, reviewing }.
export async function lists() {
  return shapeLists(await graphql(LISTS));
}
