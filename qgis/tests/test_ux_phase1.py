"""UX Phase 1 unit tests: state model, recording, wording, sample.

Pure Python only (no QGIS host), runnable with:
    python3 -m unittest qgis/tests/test_ux_phase1.py
or directly: python3 qgis/tests/test_ux_phase1.py
"""
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from amenonu_qgis import sample_data, ux_text
from amenonu_qgis.state import DockState, record_settings


class FakeProject:
    """QgsProject entry stand-in with injectable write failures."""

    def __init__(self, entries=None, fail_keys=(), corrupt_keys=()):
        self.entries = dict(entries or {})
        self.fail_keys = set(fail_keys)
        self.corrupt_keys = set(corrupt_keys)
        self.writes = []

    def readEntry(self, scope, key, default):
        return (self.entries.get(key, default), key in self.entries)

    def writeEntry(self, scope, key, value):
        self.writes.append(key)
        if key in self.fail_keys:
            return False
        self.entries[key] = value + "!" if key in self.corrupt_keys else value
        return True

    def removeEntry(self, scope, key):
        self.entries.pop(key, None)
        return True


class StateTest(unittest.TestCase):
    def test_never_saved_before_disk_confirmation(self):
        state = DockState()
        state.mark_edited()
        self.assertIn("編集中（未反映）", state.label())
        state.mark_listed()
        self.assertIn("一覧反映済み（未記録）", state.label())
        self.assertNotIn("保存済み", state.label())
        state.mark_recorded()
        self.assertIn("QGISに記録済み（プロジェクト保存待ち）", state.label())
        self.assertNotIn("ディスク保存済み", state.label())
        state.mark_disk_saved()
        self.assertEqual(state.label(), "ディスク保存済み")
        self.assertEqual(state.phase, "saved")

    def test_disk_save_keeps_pending_edits_visible(self):
        state = DockState()
        state.mark_listed()
        state.mark_recorded()
        state.mark_edited()
        state.mark_listed(reflected=False)
        state.mark_disk_saved()
        label = state.label()
        self.assertIn("編集中（未反映）", label)
        self.assertIn("未記録", label)
        self.assertIn("記録分はディスク保存済み", label)

    def test_running_overlay_and_live(self):
        state = DockState()
        state.set_running(True)
        self.assertTrue(state.label().startswith("実行中"))
        state.set_running(True, live=True)
        self.assertIn("実行中（ライブ）", state.label())
        state.set_running(False)
        self.assertNotIn("実行中", state.label())

    def test_restored_and_reset(self):
        state = DockState()
        state.mark_restored(disk_saved=True)
        self.assertEqual(state.label(), "ディスク保存済み")
        state.mark_restored(disk_saved=False)
        self.assertIn("プロジェクト保存待ち", state.label())
        state.mark_edited()
        state.reset()
        self.assertFalse(state.unreflected or state.unrecorded or state.disk_saved)

    def test_restored_without_entries_waits_for_nothing(self):
        state = DockState()
        state.mark_restored(disk_saved=False, recorded=False)
        self.assertEqual(state.label(), "変更なし")
        state.mark_listed()
        state.mark_recorded()
        state.mark_listed(reflected=False)
        self.assertIn("前回記録分はプロジェクト保存待ち", state.label())

    def test_disk_saved_without_record_is_noop(self):
        state = DockState()
        state.mark_disk_saved()
        self.assertNotIn("ディスク保存済み", state.label())


class RecordSettingsTest(unittest.TestCase):
    def test_success_writes_both_entries(self):
        project = FakeProject({"/groundV1": "old-g", "/analysesV1": "old-a"})
        result = record_settings(project, "new-g", "new-a")
        self.assertTrue(result.ok)
        self.assertEqual(project.entries, {"/groundV1": "new-g", "/analysesV1": "new-a"})

    def test_analyses_failure_restores_originals(self):
        project = FakeProject({"/groundV1": "old-g", "/analysesV1": "old-a"},
                              fail_keys={"/analysesV1"})
        result = record_settings(project, "new-g", "new-a")
        self.assertFalse(result.ok)
        self.assertEqual(result.stage, "analyses")
        self.assertTrue(result.rolled_back)
        # Ground was written first, then restored: no partial state.
        self.assertEqual(project.entries, {"/groundV1": "old-g", "/analysesV1": "old-a"})

    def test_ground_failure_keeps_originals(self):
        project = FakeProject({"/groundV1": "old-g", "/analysesV1": "old-a"},
                              fail_keys={"/groundV1"})
        result = record_settings(project, "new-g", "new-a")
        self.assertFalse(result.ok)
        self.assertEqual(project.entries, {"/groundV1": "old-g", "/analysesV1": "old-a"})

    def test_absent_originals_are_removed_on_rollback(self):
        project = FakeProject(fail_keys={"/analysesV1"})
        result = record_settings(project, "new-g", "new-a")
        self.assertFalse(result.ok)
        self.assertTrue(result.rolled_back)
        self.assertEqual(project.entries, {})

    def test_backup_failure_aborts_before_overwrite(self):
        project = FakeProject({"/groundV1": "{broken", "/analysesV1": "old-a"},
                              fail_keys={"/groundV1_backup"})
        result = record_settings(project, "new-g", "new-a",
                                 backups={"/groundV1": "{broken"})
        self.assertFalse(result.ok)
        self.assertEqual(result.stage, "backup")
        self.assertEqual(project.entries["/groundV1"], "{broken")
        self.assertEqual(project.entries["/analysesV1"], "old-a")

    def test_backup_preserved_on_success(self):
        project = FakeProject({"/analysesV1": "[broken"})
        result = record_settings(project, "{}", "[]",
                                 backups={"/analysesV1": "[broken"})
        self.assertTrue(result.ok)
        self.assertEqual(project.entries["/analysesV1_backup"], "[broken")
        self.assertEqual(project.entries["/analysesV1"], "[]")

    def test_readback_mismatch_rolls_back(self):
        project = FakeProject({"/groundV1": "old-g", "/analysesV1": "old-a"},
                              corrupt_keys={"/analysesV1"})
        result = record_settings(project, "new-g", "new-a")
        self.assertFalse(result.ok)
        self.assertEqual(result.stage, "verify")
        self.assertEqual(project.entries["/groundV1"], "old-g")


class WordingTest(unittest.TestCase):
    def test_every_label_has_a_tooltip(self):
        for key in ux_text.LABELS:
            self.assertIn(key, ux_text.TOOLTIPS, key)
            self.assertTrue(ux_text.TOOLTIPS[key].strip(), key)

    def test_tooltips_cover_all_controls(self):
        expected = {
            "add_visible", "layers", "visible", "title", "kind", "resolution",
            "mesh", "size", "rings", "center", "center_button", "methods",
            "fields", "palette", "height", "width_field", "road_width",
            "depth_field", "deck_depth", "ribbon_mode", "elevation",
            "base_height", "deck_height", "time_field", "begin", "end",
            "seconds", "z_field", "bottom", "top", "thickness", "opacity",
            "base", "base_alpha", "dem", "relief", "ground_only", "cli",
            "browse", "optimize", "add_analysis", "update_analysis",
            "analyses", "move_up", "move_down", "remove_analysis",
            "save_plans", "run", "stop", "live", "export", "wide",
            "external", "sample", "guide",
        }
        self.assertTrue(expected <= set(ux_text.TOOLTIPS))

    def test_exact_numbers(self):
        self.assertIn("約75.9m", ux_text.TOOLTIPS["resolution"])
        self.assertIn("場所により異なります", ux_text.TOOLTIPS["resolution"])
        self.assertIn("24%", ux_text.TOOLTIPS["height"])
        self.assertIn("100,000m", ux_text.TOOLTIPS["height"])
        limits = ux_text.TOOLTIPS["kind"]
        for text in ("100,000地物", "1,000,000頂点", "4,096セル",
                     "平面4,096区画", "非空65,536区画"):
            self.assertIn(text, limits)
        self.assertIn("例示値", ux_text.TOOLTIPS["road_width"])
        self.assertIn("10m", ux_text.TOOLTIPS["road_width"])
        self.assertIn("例示値", ux_text.TOOLTIPS["deck_depth"])
        self.assertIn("1.5m", ux_text.TOOLTIPS["deck_depth"])
        # Display height vs real height, terrain emphasis as display effect.
        self.assertIn("実際の標高・高さではありません", ux_text.TOOLTIPS["methods"])
        self.assertIn("表示上の効果", ux_text.TOOLTIPS["relief"])
        self.assertIn("測定値そのものは変わりません", ux_text.TOOLTIPS["relief"])

    def test_h3_hint_follows_resolution(self):
        self.assertIn("約75.9 m", ux_text.h3_edge_hint(10))
        self.assertIn("場所により異なります", ux_text.h3_edge_hint(10))
        # Finer resolution -> smaller edge; coarser -> larger.
        self.assertIn("約28.7 m", ux_text.h3_edge_hint(11))
        self.assertIn("約201 m", ux_text.h3_edge_hint(9))
        with self.assertRaises(ValueError):
            ux_text.h3_edge_hint(16)

    def test_guide_only_mentions_implemented_features(self):
        guide = ux_text.GUIDE_TEXT + ux_text.CLI_NOTE
        self.assertIn("3Dビューを開く", guide)
        self.assertIn("CLI は不要", ux_text.CLI_NOTE)
        for unimplemented in ("プリセット", "模式図", "サマリ", "目的を選"):
            self.assertNotIn(unimplemented, guide)

    def test_secondary_actions_explain_purpose_and_limits(self):
        self.assertIn("ライブ", ux_text.SECONDARY_NOTE)
        self.assertIn("リボンは未対応", ux_text.SECONDARY_NOTE)
        self.assertIn("格子・時空間集計は未対応", ux_text.SECONDARY_NOTE)


class SampleTest(unittest.TestCase):
    def test_synthetic_sample_is_deterministic_and_fictional(self):
        first = sample_data.sample_buildings()
        self.assertEqual(first, sample_data.sample_buildings())
        self.assertGreaterEqual(len(first), 12)
        for building in first:
            self.assertIn("架空", building["name"])
            self.assertGreater(building[sample_data.HEIGHT_FIELD], 0)
            ring = building["ring"]
            self.assertEqual(ring[0], ring[-1])  # closed ring
            self.assertEqual(len(ring), 5)

    def test_sample_extent_covers_buildings(self):
        min_lon, min_lat, max_lon, max_lat = sample_data.sample_extent()
        self.assertLess(min_lon, max_lon)
        self.assertLess(min_lat, max_lat)
        # Small area: original-form limits are nowhere near reached.
        self.assertLess(max_lon - min_lon, 0.05)
        self.assertLess(max_lat - min_lat, 0.05)

    def test_sample_ships_via_python_allowlist(self):
        # package.py ships amenonu_qgis/*.py, so the generated sample needs
        # no allowlist change and adds no data file to the ZIP.
        plugin = ROOT / "amenonu_qgis"
        shipped = {path.name for path in plugin.glob("*.py")}
        for module in ("sample_data.py", "state.py", "ux_text.py", "plugin.py"):
            self.assertIn(module, shipped)
        size = sum((plugin / name).stat().st_size
                   for name in ("sample_data.py", "state.py", "ux_text.py"))
        self.assertLess(size, 64 * 1024)


class PluginWiringTest(unittest.TestCase):
    """Source-level checks for wiring that needs a QGIS host to run."""

    @classmethod
    def setUpClass(cls):
        cls.source = (ROOT / "amenonu_qgis" / "plugin.py").read_text(encoding="utf8")

    def test_project_saved_drives_disk_state(self):
        self.assertIn("projectSaved.connect(self._project_saved)", self.source)
        self.assertIn("mark_disk_saved", self.source)
        self.assertIn("プロジェクト保存待ち", self.source)

    def test_advanced_group_holds_cli_and_optimizer(self):
        advanced = self.source.index('heading("advanced")')
        self.assertLess(advanced, self.source.index("form.addRow(self.browse_button)"))
        self.assertLess(advanced, self.source.index("form.addRow(self.optimize_button)"))
        # Guide and layer groups come before the advanced group.
        self.assertLess(self.source.index('heading("guide")'), advanced)
        self.assertLess(self.source.index('heading("layer")'), advanced)

    def test_sample_adds_new_layer_only(self):
        self.assertIn("addMapLayer(layer)", self.source)
        self.assertIn("amenonu/sample", self.source)
        self.assertNotIn("removeMapLayer", self.source)


if __name__ == "__main__":
    unittest.main()
