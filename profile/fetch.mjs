// Reads public GitHub data for the profile cards and saves it to profile/data/github.json.
// Needs GITHUB_TOKEN. Without one it prints a message and exits cleanly, and render.mjs
// falls back to clearly labelled sample data.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(await readFile(join(here, 'config.json'), 'utf8'));
const token = process.env.GITHUB_TOKEN;

if (!token) {
  console.log('fetch: no GITHUB_TOKEN set, skipping. render.mjs will use sample data.');
  process.exit(0);
}

async function gql(query, variables) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      authorization: `bearer ${token}`,
      'content-type': 'application/json',
      'user-agent': 'profile-cards',
    },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) throw new Error(`GitHub API ${res.status}: ${await res.text()}`);
  const json = await res.json();
  if (json.errors) throw new Error(`GitHub API: ${JSON.stringify(json.errors)}`);
  return json.data;
}

const login = config.username;

// Profile, totals, and every public repo the user owns (forks excluded).
const repos = [];
let profile;
let cursor = null;
do {
  const data = await gql(
    `query($login: String!, $cursor: String) {
      user(login: $login) {
        login name createdAt
        followers { totalCount }
        pullRequests { totalCount }
        issues { totalCount }
        repositories(ownerAffiliations: OWNER, privacy: PUBLIC, isFork: false, first: 100, after: $cursor) {
          totalCount
          pageInfo { hasNextPage endCursor }
          nodes {
            name stargazerCount
            languages(first: 20, orderBy: { field: SIZE, direction: DESC }) {
              edges { size node { name } }
            }
          }
        }
      }
    }`,
    { login, cursor },
  );
  profile = data.user;
  repos.push(...profile.repositories.nodes);
  cursor = profile.repositories.pageInfo.hasNextPage ? profile.repositories.pageInfo.endCursor : null;
} while (cursor);

// Contributions, one year at a time (the API allows at most one year per query).
const now = new Date();
const start = new Date(profile.createdAt);
const days = new Map();
let commits = 0;
for (let from = new Date(start); from < now; ) {
  const to = new Date(Math.min(now.getTime(), new Date(from).setUTCFullYear(from.getUTCFullYear() + 1)));
  const data = await gql(
    `query($login: String!, $from: DateTime!, $to: DateTime!) {
      user(login: $login) {
        contributionsCollection(from: $from, to: $to) {
          totalCommitContributions
          restrictedContributionsCount
          contributionCalendar { weeks { contributionDays { date contributionCount } } }
        }
      }
    }`,
    { login, from: from.toISOString(), to: to.toISOString() },
  );
  const c = data.user.contributionsCollection;
  commits += c.totalCommitContributions;
  for (const w of c.contributionCalendar.weeks)
    for (const d of w.contributionDays) days.set(d.date, d.contributionCount);
  from = to;
}

// The past year exactly as GitHub draws it on the profile (default window).
const yearData = await gql(
  `query($login: String!) {
    user(login: $login) {
      contributionsCollection {
        contributionCalendar {
          totalContributions
          weeks { contributionDays { date contributionCount } }
        }
      }
    }
  }`,
  { login },
);
const cal = yearData.user.contributionsCollection.contributionCalendar;

const languages = {};
for (const r of repos)
  for (const e of r.languages.edges) languages[e.node.name] = (languages[e.node.name] ?? 0) + e.size;

const out = {
  fetchedAt: now.toISOString(),
  login: profile.login,
  name: profile.name,
  createdAt: profile.createdAt,
  totals: {
    contributions: [...days.values()].reduce((s, c) => s + c, 0), // all time, private ones included as counts
    commits,
    pullRequests: profile.pullRequests.totalCount,
    issues: profile.issues.totalCount,
    stars: repos.reduce((s, r) => s + r.stargazerCount, 0),
    repos: profile.repositories.totalCount,
    followers: profile.followers.totalCount,
  },
  languages,
  year: {
    total: cal.totalContributions,
    weeks: cal.weeks.map((w) => w.contributionDays.map((d) => ({ date: d.date, count: d.contributionCount }))),
  },
  days: [...days.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, count]) => ({ date, count })),
};

await mkdir(join(here, 'data'), { recursive: true });
await writeFile(join(here, 'data', 'github.json'), JSON.stringify(out, null, 2));
console.log(
  `fetch: saved profile/data/github.json (${out.totals.commits} commits, ${out.totals.repos} repos, ` +
    `${out.year.total} contributions in the past year)`,
);
