"""Private bounded segment index and a single acknowledged delivery cursor."""
from contextlib import closing
import json
from pathlib import Path
import sqlite3


class Store:
    def __init__(self, database: Path):
        self.database = database
        with closing(self.connect()) as connection:
            connection.execute("PRAGMA journal_mode=WAL")
            connection.executescript("""
                CREATE TABLE part(
                    seq INTEGER PRIMARY KEY AUTOINCREMENT,
                    start REAL NOT NULL, end REAL NOT NULL,
                    payload TEXT NOT NULL
                );
                CREATE TABLE cursor(
                    id INTEGER PRIMARY KEY CHECK(id=1), ack INTEGER NOT NULL, at REAL NOT NULL,
                    expired INTEGER NOT NULL, expired_at REAL NOT NULL
                );
                INSERT INTO cursor VALUES(1,0,0,0,0);
                CREATE TABLE offer(seq INTEGER PRIMARY KEY, end REAL NOT NULL);
            """)

    def connect(self):
        connection = sqlite3.connect(self.database, timeout=4, isolation_level=None)
        connection.row_factory = sqlite3.Row
        return connection

    def publish(self, start, end, payload):
        with closing(self.connect()) as connection:
            return connection.execute("INSERT INTO part(start,end,payload) VALUES (?,?,?)",
                                      (start, end, json.dumps(payload, ensure_ascii=False))).lastrowid

    def update_stage(self, seq, stage, status):
        with closing(self.connect()) as connection:
            connection.execute("BEGIN IMMEDIATE")
            row = connection.execute("SELECT payload FROM part WHERE seq=?", (seq,)).fetchone()
            if not row:
                return False
            data = json.loads(row["payload"])
            if data["state"] != "ready":
                return False
            data[stage] = status
            connection.execute("UPDATE part SET payload=? WHERE seq=?", (json.dumps(data, ensure_ascii=False), seq))
            connection.commit()
            return True

    def expire(self, cutoff):
        with closing(self.connect()) as connection:
            connection.execute("BEGIN IMMEDIATE")
            rows = []
            for row in connection.execute("SELECT * FROM part ORDER BY seq"):
                if row["end"] > cutoff:
                    break
                rows.append(row)
            if rows:
                latest = rows[-1]
                connection.execute("UPDATE cursor SET expired=?,expired_at=? WHERE id=1", (latest["seq"], latest["end"]))
                connection.execute("DELETE FROM part WHERE seq<=?", (latest["seq"],))
            connection.commit()
        return [self.item(row) for row in rows]

    @staticmethod
    def item(row):
        return dict(sequence=row["seq"], startS=row["start"], endS=row["end"], **json.loads(row["payload"]))

    def read(self, limit, interval=None):
        with closing(self.connect()) as connection:
            connection.execute("BEGIN IMMEDIATE" if interval is None else "BEGIN")
            c = connection.execute("SELECT * FROM cursor").fetchone()
            tail = connection.execute("SELECT max(end) FROM part").fetchone()[0]
            result = dict(cursor={"through": c["ack"], "atS": c["at"]},
                          retainedFromS=c["expired_at"], indexedThroughS=tail if tail is not None else c["expired_at"])
            if interval is not None:
                start, end = interval
                selected = list(connection.execute("SELECT * FROM part WHERE end>? AND start<? ORDER BY seq LIMIT ?",
                                                   (start, end, limit)))
                if start < c["expired_at"]:
                    result["expired"] = dict(startS=start, endS=min(end, c["expired_at"]))
                result["items"] = [dict(self.item(row), reviewStartS=max(start, row["start"]),
                                        reviewEndS=min(end, row["end"])) for row in selected]
                connection.commit()
                return result

            after = max(c["ack"], c["expired"])
            selected = list(connection.execute("SELECT * FROM part WHERE seq>? ORDER BY seq LIMIT ?",
                                               (after, limit)))
            offers = []
            if c["ack"] < c["expired"]:
                result["expired"] = dict(state="expired", startS=c["at"], endS=c["expired_at"],
                                         acknowledgeThrough=c["expired"])
                offers.append((c["expired"], c["expired_at"]))
            result["items"] = [self.item(row) for row in selected]
            if selected:
                offers.append((selected[-1]["seq"], selected[-1]["end"]))
            if offers:
                result["acknowledgeThrough"] = offers[-1][0]
                connection.executemany("INSERT OR IGNORE INTO offer VALUES(?,?)", offers)
                connection.execute("DELETE FROM offer WHERE seq NOT IN (SELECT seq FROM offer ORDER BY seq DESC LIMIT 64)")
            connection.commit()
        return result

    def acknowledge(self, through):
        with closing(self.connect()) as connection:
            connection.execute("BEGIN IMMEDIATE")
            c = connection.execute("SELECT * FROM cursor").fetchone()
            if through <= c["ack"]:
                return dict(through=c["ack"], atS=c["at"])
            offered = connection.execute("SELECT end FROM offer WHERE seq=?", (through,)).fetchone()
            if not offered:
                raise ValueError("Confirm a sequence returned by read")
            at = offered["end"]
            connection.execute("UPDATE cursor SET ack=?,at=? WHERE id=1", (through, at))
            connection.execute("DELETE FROM offer WHERE seq<=?", (through,))
            connection.commit()
            return dict(through=through, atS=at)
