const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function readDB() {
  ensureDir();
  if (!fs.existsSync(DB_FILE)) {
    const { buildSeed } = require('./seed');
    const seed = buildSeed();
    writeDB(seed);
    return seed;
  }
  try {
    return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } catch {
    const { buildSeed } = require('./seed');
    const seed = buildSeed();
    writeDB(seed);
    return seed;
  }
}

function writeDB(db) {
  ensureDir();
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), 'utf8');
}

function updateDB(mutator) {
  const db = readDB();
  const result = mutator(db);
  writeDB(db);
  return result;
}

function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

module.exports = { readDB, writeDB, updateDB, uid, DB_FILE };
