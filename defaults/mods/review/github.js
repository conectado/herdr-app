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
import { checksOfJobs, ciOf, expiryOf, logExcerpt, mergeLists, shapeDetail, shapeLists, tokensOf } from "./shape.js";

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
      comments(first: 50) { nodes { author { login } body createdAt url diffHunk originalCommit { oid } } } } }
    reviews(last: 40) { nodes { author { login } state body submittedAt } }
  } }
}`;

// The token that reads a repo: its owner's, else the one for the rest.
async function reader(repo) {
  const { tokens, api } = await access();
  const owner = repo.split("/")[0].toLowerCase();
  const token = tokens[owner] ?? tokens["*"] ?? Object.values(tokens)[0];
  if (!token) throw new GitHubError("No token yet.", true);
  return { api, owner, token };
}

// One pull request in full (see shapeDetail).
export async function pull(repo, number) {
  const to = await reader(repo), [owner, name] = repo.split("/");
  const data = await graphql(to, DETAIL, { owner, name, number });
  const detail = shapeDetail(data.repository?.pullRequest, data.viewer?.login);
  if (!detail) throw new GitHubError(`GitHub has no pull request ${repo}#${number} for this token.`);
  // A fine-grained token gets the rollup's state but not its check runs: the
  // checks are then the jobs of the head commit's workflow runs.
  if (!detail.checks.length && detail.sha) {
    try {
      const [runs, status] = await Promise.all([rest(to, `/repos/${repo}/actions/runs?head_sha=${detail.sha}&per_page=100`), rest(to, `/repos/${repo}/commits/${detail.sha}/status`)]);
      const jobs = {};
      await Promise.all((runs?.workflow_runs ?? []).slice(0, 30).map(async (run) => {
        jobs[run.id] = (await rest(to, `/repos/${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`))?.jobs ?? [];
      }));
      detail.checks = checksOfJobs(runs?.workflow_runs, jobs);
      detail.ci = detail.ci ?? ciOf(runs?.workflow_runs, status);
    } catch {}
  }
  return detail;
}

// Why a job failed: the end of its log (see logExcerpt). GitHub answers with a
// redirect to a signed address on another host; it is followed by hand,
// without the token, which that host neither needs nor should see.
export async function jobLog(repo, job) {
  const to = await reader(repo);
  const where = await fetch(`${to.api}/repos/${repo}/actions/jobs/${job}/logs`, { redirect: "manual", headers: { Authorization: `Bearer ${to.token}`, "User-Agent": "herdr-app" } });
  const log = where.status >= 300 && where.status < 400 && where.headers.location ? await fetch(where.headers.location) : where;
  if (!log.ok) throw new GitHubError(log.status === 410 ? "The job's log has expired." : `The job's log couldn't be read (${log.status}).`);
  return logExcerpt(await log.text());
}

// A reply on a review thread, as the person. The one thing here that writes to
// GitHub: it needs a token with "Pull requests: Read and write", and a
// read-only one is refused, which is said plainly.
export async function reply(repo, thread, body) {
  const to = await reader(repo);
  const query = "mutation($thread: ID!, $body: String!) { addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $thread, body: $body }) { comment { url } } }";
  let response;
  try {
    response = await fetch(`${to.api}/graphql`, { method: "POST", headers: { Authorization: `Bearer ${to.token}`, "Content-Type": "application/json", "User-Agent": "herdr-app" }, body: JSON.stringify({ query, variables: { thread, body } }) });
  } catch (e) {
    throw new GitHubError(`GitHub can't be reached: ${e?.message ?? e}`);
  }
  let answer = null;
  try { answer = await response.json(); } catch {}
  const url = answer?.data?.addPullRequestReviewThreadReply?.comment?.url;
  if (url) return url;
  const why = answer?.errors?.[0]?.message ?? answer?.message ?? `GitHub answered ${response.status}.`;
  if (response.status === 401 || response.status === 403 || /not accessible|permission|forbidden/i.test(why)) {
    throw new GitHubError(`Your token for ${to.owner === "*" ? "this repository" : to.owner} is read-only. To reply from Herdr, give it "Pull requests: Read and write" on GitHub (or add a new token that has it).`, true);
  }
  throw new GitHubError(`GitHub: ${why}`);
}
