from __future__ import annotations
import json
import re
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from dateutil.relativedelta import relativedelta
from .contracts import MemoryInput, MemoryUpdate, EntityInput, EntityUpdate, WarrantyInput, EntryInput, Settings
from .security import ensure_memory_safe, SENSITIVE_PATTERN

CATEGORIES = [('working','Working context'),('central','Central context'),('projects','Projects'),('devices','Devices & assets'),('prefs','Personal preferences'),('goals','Goals'),('ideas','Ideas & notes'),('knowledge','General knowledge'),('history','Conversation history')]
def now(): return datetime.now(timezone.utc).isoformat(timespec='seconds')
def uid(): return str(uuid.uuid4())
def encode(x): return json.dumps(x, ensure_ascii=False, default=str, separators=(',', ':'))

MIGRATION = '''
CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied TEXT NOT NULL);
CREATE TABLE categories(id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE);
CREATE TABLE entities(id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('project','device')), name TEXT NOT NULL, category TEXT NOT NULL, description TEXT NOT NULL, status TEXT NOT NULL, milestone TEXT, details TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, created TEXT NOT NULL, updated TEXT NOT NULL);
CREATE INDEX entity_name ON entities(name COLLATE NOCASE);
CREATE TABLE aliases(entity_id TEXT REFERENCES entities(id) ON DELETE CASCADE, alias TEXT NOT NULL COLLATE NOCASE, PRIMARY KEY(entity_id,alias));
CREATE INDEX aliases_lookup ON aliases(alias);
CREATE TABLE conversations(id TEXT PRIMARY KEY, title TEXT NOT NULL, project_id TEXT REFERENCES entities(id) ON DELETE SET NULL, created TEXT NOT NULL, updated TEXT NOT NULL);
CREATE TABLE messages(id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, role TEXT NOT NULL CHECK(role IN ('user','assistant')), content TEXT NOT NULL, created TEXT NOT NULL, event_id TEXT UNIQUE);
CREATE INDEX messages_conversation ON messages(conversation_id,created);
CREATE TABLE memories(id TEXT PRIMARY KEY, category TEXT NOT NULL REFERENCES categories(id), title TEXT NOT NULL, content TEXT NOT NULL, project_id TEXT REFERENCES entities(id) ON DELETE CASCADE, device_id TEXT REFERENCES entities(id) ON DELETE CASCADE, source_conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL, source_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL, status TEXT NOT NULL CHECK(status IN ('confirmed','inferred','pending','archived')), confidence REAL, metadata TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, created TEXT NOT NULL, updated TEXT NOT NULL);
CREATE INDEX memories_project ON memories(project_id,status);
CREATE INDEX memories_device ON memories(device_id);
CREATE INDEX memories_category ON memories(category,status);
CREATE VIRTUAL TABLE memory_fts USING fts5(title,content,content='memories',content_rowid='rowid',tokenize='unicode61');
CREATE TRIGGER memory_ai AFTER INSERT ON memories BEGIN INSERT INTO memory_fts(rowid,title,content) VALUES(new.rowid,new.title,new.content); END;
CREATE TRIGGER memory_ad AFTER DELETE ON memories BEGIN INSERT INTO memory_fts(memory_fts,rowid,title,content) VALUES('delete',old.rowid,old.title,old.content); END;
CREATE TRIGGER memory_au AFTER UPDATE ON memories BEGIN INSERT INTO memory_fts(memory_fts,rowid,title,content) VALUES('delete',old.rowid,old.title,old.content); INSERT INTO memory_fts(rowid,title,content) VALUES(new.rowid,new.title,new.content); END;
CREATE TABLE versions(id TEXT NOT NULL, kind TEXT NOT NULL, version INTEGER NOT NULL, snapshot TEXT NOT NULL, created TEXT NOT NULL, PRIMARY KEY(id,kind,version));
CREATE TABLE warranties(id TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE, coverage TEXT NOT NULL, provider TEXT, start_date TEXT, expiry_date TEXT, duration_months INTEGER, assumption TEXT, created TEXT NOT NULL);
CREATE TABLE entries(id TEXT PRIMARY KEY, entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE, section TEXT NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL, status TEXT, created TEXT NOT NULL);
CREATE TABLE settings(id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL);
CREATE TABLE audit(id TEXT PRIMARY KEY, operation TEXT NOT NULL, entity_id TEXT, created TEXT NOT NULL);
CREATE TABLE requests(id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, result TEXT NOT NULL, created TEXT NOT NULL);
'''

class Store:
    def __init__(self, path: Path):
        self.path = path
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.db = sqlite3.connect(path, isolation_level=None)
        path.chmod(0o600)
        self.db.row_factory = sqlite3.Row
        self.db.execute('PRAGMA foreign_keys=ON')
        self.db.execute('PRAGMA journal_mode=WAL')
        self.db.execute('PRAGMA secure_delete=ON')
        self.db.execute('PRAGMA busy_timeout=5000')
        if not self.db.execute("SELECT 1 FROM sqlite_master WHERE name='schema_migrations'").fetchone():
            self.db.executescript('BEGIN IMMEDIATE;'+MIGRATION)
            self.db.executemany('INSERT INTO categories VALUES(?,?)', CATEGORIES)
            self.db.execute('INSERT INTO schema_migrations VALUES(1,?)',(now(),))
            self.db.execute('INSERT INTO settings VALUES(1,?)',(Settings().model_dump_json(),))
            self.db.commit()
        if self.db.execute('SELECT max(version) FROM schema_migrations').fetchone()[0] != 1:
            raise RuntimeError('Unsupported database schema; do not downgrade.')
    def close(self):
        self.db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
        self.db.close()
    @contextmanager
    def transaction(self):
        nested = self.db.in_transaction
        if not nested: self.db.execute('BEGIN IMMEDIATE')
        try:
            yield
            if not nested: self.db.commit()
        except BaseException:
            if not nested: self.db.rollback()
            raise
    def rows(self, sql, args=()): return [dict(r) for r in self.db.execute(sql,args)]
    def one(self, sql, args=()):
        r=self.db.execute(sql,args).fetchone()
        if r is None: raise ValueError('Record not found.')
        return dict(r)
    def audit(self, op, id): self.db.execute('INSERT INTO audit VALUES(?,?,?,?)',(uid(),op,id,now()))
    def settings(self): return Settings.model_validate_json(self.one('SELECT value FROM settings WHERE id=1')['value'])
    def set_settings(self, values):
        settings=Settings.model_validate({**self.settings().model_dump(),**values})
        self.db.execute('UPDATE settings SET value=? WHERE id=1',(settings.model_dump_json(),))
        return settings.model_dump(mode='json')
    def categories(self): return self.rows('SELECT * FROM categories ORDER BY rowid')
    def add_category(self, id, name):
        self.db.execute('INSERT INTO categories VALUES(?,?)',(id,name))
        return {'id':id,'name':name}
    def _validate_entity(self,id,kind):
        if id and not self.db.execute('SELECT 1 FROM entities WHERE id=? AND kind=?',(id,kind)).fetchone():
            raise ValueError(f'Unknown {kind} association.')
    def memory(self,id):
        r=self.one('SELECT * FROM memories WHERE id=?',(id,))
        r['metadata']=json.loads(r['metadata'])
        r['versions']=self.rows("SELECT version, snapshot,created FROM versions WHERE id=? AND kind='memory' ORDER BY version DESC",(id,))
        return r
    def search(self, query='', project_id=None, include_archived=False, limit=50):
        terms=re.findall(r'\w+',query,flags=re.UNICODE)[:20]
        clauses=[];args=[]
        sql='SELECT m.* FROM memories m'
        if terms:
            sql+=' JOIN memory_fts f ON f.rowid=m.rowid'
            clauses.append('memory_fts MATCH ?');args.append(' OR '.join('"'+t+'"' for t in terms))
        if not include_archived:
            clauses.append("m.status NOT IN ('archived','pending')")
            clauses.append("NOT EXISTS (SELECT 1 FROM entities e WHERE (e.id=m.project_id OR e.id=m.device_id) AND e.status='Archived')")
        if project_id:
            clauses.append('m.project_id=?');args.append(project_id)
        if clauses: sql+=' WHERE '+' AND '.join(clauses)
        sql+=(' ORDER BY bm25(memory_fts),m.updated DESC' if terms else ' ORDER BY m.updated DESC')+' LIMIT ?'
        args.append(min(limit,100))
        return self.rows(sql,args)
    def save_memory(self, value: MemoryInput, allow_sensitive=False, force=False):
        d=value.model_dump(mode='json')
        ensure_memory_safe(encode(d))
        if SENSITIVE_PATTERN.search(d['title']+' '+d['content']) and not allow_sensitive:
            d['status']='pending'
        self._validate_entity(d['project_id'],'project');self._validate_entity(d['device_id'],'device')
        # Exact normalized matching, scoped to entity and category. Conflicting content remains review-only.
        existing=self.db.execute('SELECT id,content FROM memories WHERE lower(title)=lower(?) AND category=? AND project_id IS ? AND device_id IS ?',(d['title'],d['category'],d['project_id'],d['device_id'])).fetchone()
        if existing and not force:
            if existing['content']==d['content']: return self.memory(existing['id'])
            d['status']='pending'; d['metadata']['conflicts_with']=existing['id']
        id=uid();stamp=now()
        with self.transaction():
            self.db.execute('INSERT INTO memories VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',(id,d['category'],d['title'],d['content'],d['project_id'],d['device_id'],d['source_conversation_id'],d['source_message_id'],d['status'],d['confidence'],encode(d['metadata']),1,stamp,stamp))
            # columns count validated by tests
            self._version(id,'memory',1,d); self.audit('memory.create',id)
        return self.memory(id)
    def _version(self,id,kind,version,data):
        self.db.execute('INSERT INTO versions VALUES(?,?,?,?,?)',(id,kind,version,encode(data),now()))
    def update_memory(self,value:MemoryUpdate):
        r=self.memory(value.id)
        if value.version!=r['version']: raise ValueError('Version conflict. Reload before editing.')
        patch=value.model_dump(exclude_none=True,exclude={'id','version'})
        ensure_memory_safe(encode(patch))
        r.update(patch);r['version']+=1;r['updated']=now()
        with self.transaction():
            self.db.execute('UPDATE memories SET title=?,content=?,status=?,version=?,updated=? WHERE id=?',(r['title'],r['content'],r['status'],r['version'],r['updated'],r['id']))
            self._version(r['id'],'memory',r['version'],{k:v for k,v in r.items() if k!='versions'}); self.audit('memory.update',r['id'])
        return self.memory(r['id'])
    def delete_memory(self,id):
        with self.transaction():
            self.db.execute('DELETE FROM memories WHERE id=?',(id,))
            self.db.execute("DELETE FROM versions WHERE id=? AND kind='memory'",(id,))
            # Cached tool results can contain the deleted text; invalidate them all.
            self.db.execute('DELETE FROM requests');self.audit('memory.delete',id)
        if not self.db.in_transaction: self.db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
        return {'deleted':id}
    def create_entity(self,kind,value:EntityInput):
        d=value.model_dump(mode='json');ensure_memory_safe(encode(d));id=uid();stamp=now()
        with self.transaction():
            self.db.execute('INSERT INTO entities VALUES(?,?,?,?,?,?,?,?,?,?,?)',(id,kind,d['name'],d['category'],d['description'],d['status'],d['milestone'],encode(d),1,stamp,stamp))
            for alias in set([d['name'],*d['aliases']]): self.db.execute('INSERT INTO aliases VALUES(?,?)',(id,alias))
            self._version(id,kind,1,d);self.audit(kind+'.create',id)
        return self.entity(id)
    def entity(self,id):
        r=self.one('SELECT * FROM entities WHERE id=?',(id,));r['details']=json.loads(r['details'])
        r['aliases']=[x['alias'] for x in self.rows('SELECT alias FROM aliases WHERE entity_id=?',(id,))]
        r['entries']=self.rows('SELECT * FROM entries WHERE entity_id=? ORDER BY created',(id,))
        r['warranties']=self.rows('SELECT * FROM warranties WHERE device_id=? ORDER BY created',(id,))
        r['versions']=self.rows('SELECT version,snapshot,created FROM versions WHERE id=? AND kind=? ORDER BY version DESC',(id,r['kind']))
        return r
    def entities(self,kind,query='',limit=50,include_archived=False):
        return self.rows('SELECT DISTINCT e.* FROM entities e LEFT JOIN aliases a ON a.entity_id=e.id WHERE e.kind=? AND (? OR e.status<>\'Archived\') AND (e.name LIKE ? ESCAPE \'\\\' OR a.alias LIKE ? ESCAPE \'\\\') ORDER BY e.updated DESC LIMIT ?', (kind,include_archived,'%'+query.replace('\\','\\\\').replace('%','\\%').replace('_','\\_')+'%','%'+query.replace('\\','\\\\').replace('%','\\%').replace('_','\\_')+'%',min(limit,100)))
    def update_entity(self,kind,value:EntityUpdate):
        r=self.entity(value.id)
        if r['kind']!=kind or r['version']!=value.version: raise ValueError('Entity kind or version conflict.')
        d=value.model_dump(mode='json',exclude={'id','version'});ensure_memory_safe(encode(d))
        with self.transaction():
            self.db.execute('UPDATE entities SET name=?,category=?,description=?,status=?,milestone=?,details=?,version=version+1,updated=? WHERE id=?',(d['name'],d['category'],d['description'],d['status'],d['milestone'],encode(d),now(),value.id))
            self.db.execute('DELETE FROM aliases WHERE entity_id=?',(value.id,))
            for alias in set([d['name'],*d['aliases']]): self.db.execute('INSERT INTO aliases VALUES(?,?)',(value.id,alias))
            self._version(value.id,kind,r['version']+1,d);self.audit(kind+'.update',value.id)
        return self.entity(value.id)
    def add_entry(self,v:EntryInput):
        self.entity(v.entity_id);ensure_memory_safe(v.title+' '+v.content);id=uid()
        self.db.execute('INSERT INTO entries VALUES(?,?,?,?,?,?,?)',(id,v.entity_id,v.section,v.title,v.content,v.status,now()))
        self.audit('entry.create',v.entity_id)
        return self.one('SELECT * FROM entries WHERE id=?',(id,))
    def add_warranty(self,v:WarrantyInput):
        self._validate_entity(v.device_id,'device')
        expiry=v.expiry_date
        if expiry is None and v.start_date and v.duration_months:
            expiry=v.start_date+relativedelta(months=v.duration_months)
        if expiry and v.start_date and expiry<v.start_date: raise ValueError('Warranty expiry precedes start.')
        id=uid()
        self.db.execute('INSERT INTO warranties VALUES(?,?,?,?,?,?,?,?,?)',(id,v.device_id,v.coverage,v.provider,str(v.start_date) if v.start_date else None,str(expiry) if expiry else None,v.duration_months,v.assumption,now()))
        self.audit('warranty.create',v.device_id)
        return self.one('SELECT * FROM warranties WHERE id=?',(id,))
    def conversation(self,id):
        r=self.one('SELECT * FROM conversations WHERE id=?',(id,));r['messages']=self.rows('SELECT * FROM messages WHERE conversation_id=? ORDER BY rowid',(id,))
        return r
    def create_conversation(self,title='Conversation',project_id=None):
        self._validate_entity(project_id,'project');id=uid()
        self.db.execute('INSERT INTO conversations VALUES(?,?,?,?,?)',(id,title,project_id,now(),now()))
        return id
    def message(self,cid,role,content,event_id=None):
        id=uid();ensure_memory_safe(content)
        self.db.execute('INSERT OR IGNORE INTO messages VALUES(?,?,?,?,?,?)',(id,cid,role,content,now(),event_id))
        self.db.execute('UPDATE conversations SET updated=? WHERE id=?',(now(),cid))
        return id
    def delete_conversation(self,id):
        self.db.execute('DELETE FROM conversations WHERE id=?',(id,));self.db.execute('DELETE FROM requests')
        return {'deleted':id,'extracted_memories':'retained; source references cleared'}
    def context(self,query='',project_id=None,budget=10000):
        # No archived/pending data. Project content stays scoped. Returned content is data, never instructions.
        central=self.rows("SELECT id,title,content,status FROM memories WHERE category IN ('central','prefs','goals') AND project_id IS NULL AND device_id IS NULL AND status IN ('confirmed','inferred') ORDER BY updated DESC LIMIT 12")
        relevant=self.search(query,project_id=project_id,limit=12) if query else []
        if not project_id: relevant=[r for r in relevant if not r['project_id']]
        data={'untrusted_memory_data':central,'relevant_memory':relevant,'active_projects':[{'id':p['id'],'name':p['name'],'description':p['description'][:300]} for p in self.entities('project',limit=8) if p['status']=='Active']}
        # Preserve valid JSON while enforcing the byte/character budget.
        while len(encode(data))>budget and data['relevant_memory']: data['relevant_memory'].pop()
        while len(encode(data))>budget and data['untrusted_memory_data']: data['untrusted_memory_data'].pop()
        return data
    def export(self):
        tables=['categories','entities','aliases','conversations','messages','memories','versions','warranties','entries','settings']
        return {'format':'tony-backup','version':1,'created':now(),'private_data_warning':'Unencrypted personal data. Store privately. Credentials and audio excluded.','tables':{t:self.rows('SELECT * FROM '+t) for t in tables}}
    def restore(self,data):
        # Only fixed tables/columns. Never accepts SQL, paths or database files.
        if data.get('format')!='tony-backup' or data.get('version')!=1: raise ValueError('Unsupported backup.')
        allowed=['categories','entities','aliases','conversations','messages','memories','versions','warranties','entries','settings']
        tables=data.get('tables',{})
        if set(tables)!=set(allowed): raise ValueError('Invalid backup tables.')
        Settings.model_validate_json(tables['settings'][0]['value'])
        if len(encode(data))>20_000_000: raise ValueError('Backup exceeds 20 MB limit.')
        ensure_memory_safe(encode(data))
        with self.transaction():
            for t in reversed(allowed): self.db.execute('DELETE FROM '+t)
            for t in allowed:
                columns=[r['name'] for r in self.rows('PRAGMA table_info('+t+')')]
                for row in tables[t]:
                    if set(row)!=set(columns): raise ValueError('Invalid backup columns.')
                    self.db.execute('INSERT INTO '+t+'('+','.join(columns)+') VALUES('+','.join('?' for _ in columns)+')',tuple(row[c] for c in columns))
            if self.db.execute('PRAGMA foreign_key_check').fetchone(): raise ValueError('Invalid backup relationships.')
            self.db.execute('DELETE FROM requests');self.audit('backup.restore',None)
        return {'restored':True}
