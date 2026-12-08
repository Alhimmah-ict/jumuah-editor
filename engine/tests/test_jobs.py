import threading

import pytest

from jumuah_engine.jobs import JobStore, Runner


def make(tmp_path, handlers, events=None):
    store = JobStore(tmp_path / "jobs.db")
    events = events if events is not None else []
    return store, Runner(store, handlers, lambda m, p: events.append((m, p))), events


def test_steps_run_in_order_and_persist(tmp_path):
    seen = []
    store, runner, _ = make(tmp_path, {"k": lambda job, step, cb: seen.append(step)})
    jid = store.submit("k", "p1", ["a", "b", "c"])
    assert store.get(jid).state == "queued"
    runner.run(jid)
    rec = JobStore(tmp_path / "jobs.db").get(jid)
    assert seen == ["a", "b", "c"]
    assert rec.done_steps == ["a", "b", "c"]
    assert rec.state == "done" and rec.error is None
    assert rec.project_id == "p1" and rec.kind == "k" and rec.steps == ["a", "b", "c"]


def test_resume_skips_done_steps(tmp_path):
    seen = []

    def crashing(job, step, cb):
        if step == "s2":
            raise SystemExit(1)
        seen.append(step)

    store, runner, _ = make(tmp_path, {"k": crashing})
    jid = store.submit("k", "p", ["s1", "s2", "s3"])
    with pytest.raises(SystemExit):
        runner.run(jid)
    assert seen == ["s1"]

    store2 = JobStore(tmp_path / "jobs.db")
    assert [r.job_id for r in store2.resumable()] == [jid]
    seen2 = []
    Runner(store2, {"k": lambda j, s, cb: seen2.append(s)}, lambda m, p: None).run(jid)
    assert seen2 == ["s2", "s3"]
    assert store2.get(jid).state == "done"


def test_cancel_stops_before_next_step(tmp_path):
    seen = []
    holder = {}

    def h(job, step, cb):
        seen.append(step)
        if step == "a":
            holder["r"].cancel(job.job_id)

    store, runner, _ = make(tmp_path, {"k": h})
    holder["r"] = runner
    jid = store.submit("k", "p", ["a", "b"])
    runner.run(jid)
    assert seen == ["a"]
    rec = store.get(jid)
    assert rec.state == "cancelled" and rec.done_steps == ["a"]
    assert store.resumable() == []


def test_failed_step_records_error(tmp_path):
    def h(job, step, cb):
        if step == "b":
            raise ValueError("boom")

    store, runner, _ = make(tmp_path, {"k": h})
    jid = store.submit("k", "p", ["a", "b", "c"])
    runner.run(jid)
    rec = store.get(jid)
    assert rec.state == "failed" and "boom" in rec.error
    assert rec.done_steps == ["a"]


def test_unknown_kind_fails(tmp_path):
    store, runner, _ = make(tmp_path, {})
    jid = store.submit("zzz", "p", ["a"])
    runner.run(jid)
    assert store.get(jid).state == "failed"


def test_progress_notifications_emitted(tmp_path):
    def h(job, step, cb):
        cb(0.5, "halfway")

    store, runner, events = make(tmp_path, {"k": h})
    jid = store.submit("k", "p", ["a"])
    runner.run(jid)
    assert ("job.progress", {"job_id": jid, "step": "a", "progress": 0.5,
                             "message": "halfway"}) in events
    assert all(m == "job.progress" for m, _ in events)
    last = events[-1][1]
    assert last["progress"] == 1.0


def test_resume_all_runs_resumable_jobs(tmp_path):
    seen = []
    store, runner, _ = make(tmp_path, {"k": lambda j, s, cb: seen.append((j.job_id, s))})
    j1 = store.submit("k", "p", ["a"])
    j2 = store.submit("k", "p", ["a", "b"])
    j3 = store.submit("k", "p", ["a"])
    store.set_state(j3, "cancelled")
    threads = runner.resume_all()
    for t in threads:
        t.join(5)
    assert sorted(seen) == sorted([(j1, "a"), (j2, "a"), (j2, "b")])
    assert store.get(j1).state == "done" and store.get(j2).state == "done"


def test_start_runs_on_worker_thread(tmp_path):
    names = []
    store, runner, _ = make(tmp_path, {"k": lambda j, s, cb: names.append(threading.current_thread())})
    jid = store.submit("k", "p", ["a"])
    runner.start(jid).join(5)
    assert names and names[0] is not threading.main_thread()


def test_rpc_submit_status_cancel_resume(tmp_path):
    import io
    import json
    import time

    from jumuah_engine.methods import default_registry
    from jumuah_engine.rpc import Server

    handlers = {"k": lambda j, s, cb: None}
    reg = default_registry(handlers=handlers, data_dir=tmp_path)
    reqs = [{"jsonrpc": "2.0", "id": 1, "method": "jobs.submit",
             "params": {"kind": "k", "project_id": "p", "steps": ["a"]}}]
    out = io.StringIO()
    Server(reg, io.StringIO("\n".join(map(json.dumps, reqs)) + "\n"), out).serve()
    job_id = json.loads(out.getvalue().splitlines()[0])["result"]["job_id"]
    for _ in range(100):
        out = io.StringIO()
        q = {"jsonrpc": "2.0", "id": 2, "method": "jobs.status", "params": {"job_id": job_id}}
        Server(reg, io.StringIO(json.dumps(q) + "\n"), out).serve()
        res = json.loads(out.getvalue())["result"]
        if res["state"] == "done":
            break
        time.sleep(0.05)
    assert res["state"] == "done" and res["done_steps"] == ["a"]
    out = io.StringIO()
    q = [{"jsonrpc": "2.0", "id": 3, "method": "jobs.cancel", "params": {"job_id": job_id}},
         {"jsonrpc": "2.0", "id": 4, "method": "jobs.resume_all"}]
    Server(reg, io.StringIO("\n".join(map(json.dumps, q)) + "\n"), out).serve()
    lines = [json.loads(x) for x in out.getvalue().splitlines()]
    assert lines[0]["result"]["ok"] is True and lines[1]["result"]["resumed"] == 0


def test_test_sleep_kind_registered_only_with_jumuah_test(monkeypatch, tmp_path):
    import time

    from jumuah_engine.methods import default_registry

    monkeypatch.delenv("JUMUAH_TEST", raising=False)
    reg = default_registry(data_dir=tmp_path / "a")
    job = reg["jobs.submit"]("_test.sleep", "p", ["x"])["job_id"]
    for _ in range(50):
        st = reg["jobs.status"](job)
        if st["state"] == "failed":
            break
        time.sleep(0.05)
    assert st["state"] == "failed" and "no handler" in st["error"]

    monkeypatch.setenv("JUMUAH_TEST", "1")
    reg = default_registry(data_dir=tmp_path / "b")
    job = reg["jobs.submit"]("_test.sleep", "p", ["a", "sleep:0.1", "c"])["job_id"]
    for _ in range(100):
        st = reg["jobs.status"](job)
        if st["state"] == "done":
            break
        time.sleep(0.05)
    assert st["state"] == "done" and st["done_steps"] == ["a", "sleep:0.1", "c"]
