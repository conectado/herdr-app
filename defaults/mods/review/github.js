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
import { mergeLists, shapeLists, tokensOf } from "./shape.js";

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

// The person's open pull requests, asked with every token: { login, mine,
// reviewing, problems }. One refused token doesn't hide what the others read.
export async function lists() {
  const { tokens, api } = await access();
  const owners = Object.keys(tokens).filter((owner, i, all) => all.findIndex((o) => tokens[o] === tokens[owner]) === i);
  if (!owners.length) throw new GitHubError("No token yet.", true);
  const answers = await Promise.allSettled(owners.map(async (owner) => shapeLists(await graphql({ api, owner, token: tokens[owner] }, LISTS))));
  const good = answers.filter((a) => a.status === "fulfilled").map((a) => a.value);
  const bad = answers.filter((a) => a.status === "rejected").map((a) => a.reason);
  if (!good.length) throw bad[0];
  return { ...mergeLists(good), problems: bad.map((e) => String(e?.message ?? e)) };
}
