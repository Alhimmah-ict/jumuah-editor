import fetch_test_media as f


def test_title_filter():
    assert f.is_target_title("Het verhaal | Vrijdagpreek | X")
    assert f.is_target_title("VRIJDAGPREEK")
    assert not f.is_target_title("KAHOOT!")
    assert not f.is_target_title("")


def test_rates_differ():
    assert not f.rates_differ("30/1", "30/1")
    assert not f.rates_differ("30/1", "30000/1001")  # within 0.2 percent? 0.1 percent
    assert f.rates_differ("30/1", "25/1")
    assert f.rates_differ("0/0", "30/1")


def test_pts_irregular():
    assert not f.pts_irregular([i / 30 for i in range(100)])
    assert f.pts_irregular([0, 0.03, 0.2, 0.21, 0.9, 0.95, 1.5, 1.52])
    assert not f.pts_irregular([0, 1])


def test_decide_vfr():
    cfr = [i / 25 for i in range(50)]
    assert not f.decide_vfr("25/1", "25/1", cfr)
    assert f.decide_vfr("25/1", "20/1", cfr)
    assert f.decide_vfr("25/1", "25/1", [0, 0.04, 0.5, 0.54, 1.2, 1.24])


def test_build_row():
    probe = {"streams": [{"codec_type": "video", "width": 1280, "height": 720,
                          "r_frame_rate": "30/1", "avg_frame_rate": "30/1"}],
             "format": {"duration": "3600.5", "size": "123"}}
    row = f.build_row("a.mp4", probe, [i / 30 for i in range(60)], video_id="x",
                      date="2025-01-03", title="t")
    assert row["duration_s"] == 3600.5 and row["fps"] == 30.0 and row["vfr"] is False
    assert row["height"] == 720 and row["size_bytes"] == 123 and row["date"] == "2025-01-03"


def test_free_space_guard():
    gb = 1024**3
    assert f.free_space_ok(20 * gb)
    assert not f.free_space_ok(20 * gb - 1)
    assert f.free_space_ok(5 * gb, min_gb=5)


def test_parse_name():
    assert f.parse_name("20250404_abc-_1.mp4") == ("2025-04-04", "abc-_1")
    assert f.parse_name("NA_abc.mp4") == (None, "NA_abc")


def test_bot_detection():
    import pytest
    with pytest.raises(f.BotBlocked):
        f.check_bot("ERROR: Sign in to confirm you're not a bot")
    f.check_bot("some other error")
