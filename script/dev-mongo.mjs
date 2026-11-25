#!/usr/bin/env node
// A MongoDB replica set in memory for local runs (change streams need a replica set; Docker is not a given on a
// laptop). Prints the URI, writes it to _scratch/mongo-uri, and stays up until Ctrl-C.
import fs from "node:fs";
import { MongoMemoryReplSet } from "mongodb-memory-server";

const port = Number(process.env.DEV_MONGO_PORT ?? 27117);
const rs = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" }, instanceOpts: [{ port }] });
const uri = rs.getUri();
fs.mkdirSync("_scratch", { recursive: true });
fs.writeFileSync("_scratch/mongo-uri", uri);
console.log(`dev mongo up: ${uri}\n(written to _scratch/mongo-uri; Ctrl-C to stop)`);
const stop = async () => { await rs.stop(); process.exit(0); };
process.on("SIGINT", stop); process.on("SIGTERM", stop);
setInterval(() => {}, 1 << 30);
