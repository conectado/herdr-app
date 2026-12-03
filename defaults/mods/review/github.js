// GitHub, read only: the person's tokens and the questions asked with them.
// The app asks; agents get only what it shows them.
//
// Tokens are kept per GitHub owner (a fine-grained token reads one owner's
// repositories) in ~/.config/herdr-app/github-tokens.json, { owner: token },
// "*" for the rest. The older one-token file, github-token, still counts as
// "*"; its second line names another API address (a test server, or GitHub
// Enterprise's).
import { appHome, readTextFile, exec } from "herdr";
import * as fs from "fs/promises";
import { checksOfRuns, ciOf, expiryOf, mergeLists, shapeDetail, shapeLists, tokensOf } from "./shape.js";

export const TOKENS_FILE = "github-tokens.json";
const SINGLE_FILE = "github-token";
const API = "https://api.github.com";

// { tokens: { owner: token }, api }.
export async function access() {
  const [text, single] = await Promise.all([readTextFile(`${appHome()}/${TOKENS_FILE}`), readTextFile(`${appHome()}/${SINGLE_FILE}`)]);
  const [token, api] = (single ?? "").split("\n").map((line) => line.trim());
  return { tokens: tokensOf(text, token), api: (api || API).replace(/\/+$/, "") };
}

// Keeps a token for an owner ("*" for the rest), readable by the person only.
export async function saveToken(owner, token) {
  const path = `${appHome()}/${TOKENS_FILE}`;
  const saved = tokensOf(await readTextFile(path), null);
  saved[owner.toLowerCase()] = token.trim();
  await fs.writeFile(path, `${JSON.stringify(saved, null, 2)}\n`);
  await exec("chmod", ["600", path]);
}

// Why GitHub didn't answer, for the person: `setup` when the token is the problem.
export class GitHubError extends Error {
  constructor(message, setup = false) {
    super(message);
    this.setup = setup;
  }
}

async function graphql(to, query, variables) {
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
  if (response.status === 401) throw new GitHubError(`GitHub refused the token${to.owner === "*" ? "" : ` for ${to.owner}`}: it is wrong, expired or revoked.`, true);
  to.expires = expiryOf(response.headers?.["github-authentication-token-expiration"]);
  let body = null;
  try { body = await response.json(); } catch {}
  if (!response.ok) throw new GitHubError(body?.message ? `GitHub: ${body.message}` : `GitHub answered ${response.status}.`, response.status === 403);
  // A token that may not read some repo still answers for the others.
  if (!body?.data) throw new GitHubError(body?.errors?.[0]?.message ? `GitHub: ${body.errors[0].message}` : "GitHub sent no data.");
  return body.data;
}

const PULL = `
  number title url isDraft updatedAt reviewDecision headRefName headRefOid baseRefName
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

async function rest(to, path) {
  const response = await fetch(`${to.api}${path}`, { headers: { Authorization: `Bearer ${to.token}`, Accept: "application/vnd.github+json", "User-Agent": "herdr-app" } });
  return response.ok ? response.json() : null;
}

// A fine-grained token may not read check runs, so the search's rollup is
// empty for private repos: those pulls' checks are read from their Actions
// runs and commit statuses instead, a few pulls at a time.
async function fillChecks(to, pulls) {
  const todo = pulls.filter((p) => !p.ci && p.sha);
  for (let i = 0; i < todo.length; i += 6) {
    await Promise.all(todo.slice(i, i + 6).map(async (p) => {
      try {
        const [runs, status] = await Promise.all([rest(to, `/repos/${p.repo}/actions/runs?head_sha=${p.sha}&per_page=100`), rest(to, `/repos/${p.repo}/commits/${p.sha}/status`)]);
        p.ci = ciOf(runs?.workflow_runs, status);
      } catch {}
    }));
  }
}

// The person's open pull requests, asked with every token: { login, mine,
// reviewing, problems, tokens: [{ owner, expires }] }. One refused token
// doesn't hide what the others read.
export async function lists() {
  const { tokens, api } = await access();
  const owners = Object.keys(tokens).filter((owner, i, all) => all.findIndex((o) => tokens[o] === tokens[owner]) === i);
  if (!owners.length) throw new GitHubError("No token yet.", true);
  const asked = owners.map((owner) => ({ api, owner, token: tokens[owner], expires: null }));
  const answers = await Promise.allSettled(asked.map(async (to) => {
    const found = shapeLists(await graphql(to, LISTS));
    await fillChecks(to, [...found.mine, ...found.reviewing]);
    return found;
  }));
  const good = answers.filter((a) => a.status === "fulfilled").map((a) => a.value);
  const bad = answers.filter((a) => a.status === "rejected").map((a) => a.reason);
  if (!good.length) throw bad[0];
  return { ...mergeLists(good), problems: bad.map((e) => String(e?.message ?? e)), tokens: asked.map(({ owner, expires }) => ({ owner, expires })) };
}

const DETAIL = `query($owner: String!, $name: String!, $number: Int!) {
  viewer { login }
  repository(owner: $owner, name: $name) { pullRequest(number: $number) {
    number title url body state isDraft updatedAt reviewDecision mergeable headRefName headRefOid baseRefName
    author { login }
    repository { nameWithOwner }
    headRepository { nameWithOwner }
    commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 100) { nodes {
      __typename
      ... on CheckRun { name status conclusion detailsUrl title summary }
      ... on StatusContext { context state targetUrl description }
    } } } } } }
    reviewThreads(first: 100) { nodes { id isResolved isOutdated path line originalLine
      comments(first: 50) { nodes { author { login } body createdAt url diffHunk } } } }
    reviews(last: 40) { nodes { author { login } state body submittedAt } }
  } }
}`;

// One pull request in full (see shapeDetail), read with its owner's token, else the one for the rest.
export async function pull(repo, number) {
  const { tokens, api } = await access();
  const [owner, name] = repo.split("/");
  const token = tokens[owner.toLowerCase()] ?? tokens["*"] ?? Object.values(tokens)[0];
  if (!token) throw new GitHubError("No token yet.", true);
  const to = { api, owner: owner.toLowerCase(), token };
  const data = await graphql(to, DETAIL, { owner, name, number });
  const detail = shapeDetail(data.repository?.pullRequest, data.viewer?.login);
  if (!detail) throw new GitHubError(`GitHub has no pull request ${repo}#${number} for this token.`);
  // Without a rollup (see fillChecks), the checks are the head commit's workflow runs.
  if (!detail.checks.length && detail.sha) {
    try {
      const [runs, status] = await Promise.all([rest(to, `/repos/${repo}/actions/runs?head_sha=${detail.sha}&per_page=100`), rest(to, `/repos/${repo}/commits/${detail.sha}/status`)]);
      detail.checks = checksOfRuns(runs?.workflow_runs);
      detail.ci = detail.ci ?? ciOf(runs?.workflow_runs, status);
    } catch {}
  }
  return detail;
}
