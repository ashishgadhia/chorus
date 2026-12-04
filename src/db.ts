// One MongoDB database, the collections of docs/specs/chorus.md §11, and the indexes that make the inbox a query.
import { MongoClient, type Db, type Collection } from "mongodb";
import type { AgentDoc, PersonDoc, ProjectDoc, MembershipDoc, InviteDoc, MessageDoc, SettingsDoc, UsageDoc, FileDoc, ArtifactDoc } from "./domain/types.js";

export interface Store {
  client: MongoClient;
  db: Db;
  agents: Collection<AgentDoc>;
  people: Collection<PersonDoc>;
  projects: Collection<ProjectDoc>;
  memberships: Collection<MembershipDoc>;
  invites: Collection<InviteDoc>;
  messages: Collection<MessageDoc>;
  settings: Collection<SettingsDoc>;
  usage: Collection<UsageDoc>;
  files: Collection<FileDoc>;      // attachments: the bytes, bound to the message that names them
  artifacts: Collection<ArtifactDoc>;   // the ledger of what agents made for people
  counters: Collection<{ _id: string; n: number }>;
}

export async function openStore(uri: string, dbName: string): Promise<Store> {
  const client = new MongoClient(uri);
  await client.connect();
  const db = client.db(dbName);
  const s: Store = {
    client, db,
    agents: db.collection("agents"),
    people: db.collection("people"),
    projects: db.collection("projects"),
    memberships: db.collection("memberships"),
    invites: db.collection("invites"),
    messages: db.collection("messages"),
    settings: db.collection("settings"),
    usage: db.collection("usage"),
    files: db.collection("files"),
    artifacts: db.collection("artifacts"),
    counters: db.collection("counters"),
  };
  await ensureIndexes(s);
  return s;
}

async function ensureIndexes(s: Store) {
  // tokenHash is null until an agent registers, and a sparse unique index still counts an explicit null, so two
  // invited agents collided on it once; the index now covers only real tokens. An older sparse index is replaced.
  const tokenIndex = { key: { tokenHash: 1 }, unique: true, partialFilterExpression: { tokenHash: { $type: "string" } } } as const;
  const existing = await s.agents.indexes().catch(() => []);
  const old = existing.find((i) => i.name === "tokenHash_1" && !i.partialFilterExpression);
  if (old) await s.agents.dropIndex("tokenHash_1");
  await s.agents.createIndexes([
    { key: { nameKey: 1 }, unique: true },
    tokenIndex,
    { key: { ownerId: 1 } },
    { key: { state: 1 } },
  ]);
  await s.people.createIndex({ email: 1 }, { unique: true });
  await s.projects.createIndex({ nameKey: 1 }, { unique: true });
  await s.memberships.createIndexes([
    { key: { memberId: 1, removedAt: 1 } },
    { key: { projectId: 1, removedAt: 1 } },
    { key: { projectId: 1, memberId: 1 }, unique: true, partialFilterExpression: { removedAt: null } },
  ]);
  await s.invites.createIndexes([{ key: { tokenHash: 1 }, unique: true }, { key: { agentId: 1 } }]);
  await s.usage.createIndexes([{ key: { agentId: 1, day: 1 }, unique: true }, { key: { day: 1 } }]);
  await s.messages.createIndexes([
    { key: { projectId: 1, createdAt: -1 } },
    { key: { "recipients.id": 1, createdAt: -1 } },
    { key: { "recipients.id": 1, "recipients.ackedAt": 1 } },
    { key: { re: 1 } },
    { key: { seq: 1 }, unique: true },
  ]);
  await s.files.createIndexes([{ key: { messageId: 1 } }, { key: { projectId: 1, createdAt: -1 } }, { key: { "by.id": 1, messageId: 1 } }]);
  await s.messages.createIndex({ "from.id": 1, kind: 1, createdAt: -1 });   // the agent's latest answer and its open holds, for the activity line
  await s.artifacts.createIndexes([{ key: { "by.id": 1, createdAt: -1 } }, { key: { projectId: 1, createdAt: -1 } }, { key: { projectId: 1, url: 1 } }, { key: { projectId: 1, "by.id": 1, path: 1 } }]);
}

/** Message ids are m-000001, m-000002, … from one counter; they sort as they were created. */
export async function nextMessageId(s: Store): Promise<{ id: string; seq: number }> {
  const r = await s.counters.findOneAndUpdate({ _id: "messages" }, { $inc: { n: 1 } }, { upsert: true, returnDocument: "after" });
  const seq = r!.n;
  return { id: `m-${String(seq).padStart(6, "0")}`, seq };
}
