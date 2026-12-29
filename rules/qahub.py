# ruleid: qahub-sql-concatenado-python
cur.execute("SELECT * FROM t WHERE a = '" + x + "'")
# ruleid: qahub-sql-concatenado-python
cur.execute(f"DELETE FROM t WHERE a = {x}")
# ruleid: qahub-sql-concatenado-python
cur.execute("SELECT * FROM t WHERE a = %s" % x)
# ok: qahub-sql-concatenado-python
cur.execute("SELECT * FROM t WHERE a = %s", (x,))
