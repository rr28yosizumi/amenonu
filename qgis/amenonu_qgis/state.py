"""Dock operation / save state model and settings recording (UX Phase 1).

Pure Python (no Qt/QGIS) so transitions and failure handling can be
unit-tested without a QGIS host.  Later phases extend this same model
instead of replacing it.

Five states are distinguished, and they can overlap (for example the
editor can hold unreflected edits while the recorded list is still
waiting for the project file to be saved), so the model keeps one flag
per concern and derives the display label from them:

1. 編集中          -- editor values not yet reflected into the list
2. 一覧反映済み    -- list / ground settings not yet recorded into QGIS
3. 実行中          -- extraction, aggregation, live sync or export running
4. QGISへの記録済み -- written to project entries, project file not saved
5. ディスク保存済み -- project file save confirmed (QgsProject.projectSaved)

"保存済み" must never be shown before the actual project save is
confirmed: recording only reaches state 4.
"""

from dataclasses import dataclass


class DockState:
    """Lightweight state model shared by the dock (Phase 1, S6)."""

    def __init__(self):
        self.reset()

    def reset(self):
        """New / cleared project: nothing edited, recorded or saved."""
        self.editor_dirty = False      # 編集中（未反映）
        self.record_dirty = False      # 一覧・背景が未記録
        self.running = False           # 実行中
        self.live = False              # 実行中の内訳: ライブ
        self.awaiting_disk = False     # 記録済み・プロジェクト保存待ち
        self.disk_saved = False        # ディスク保存済み（確認済みのみ）

    # -- editor / list ------------------------------------------------------
    def mark_edited(self):
        """Editor values changed and are not in the list yet."""
        self.editor_dirty = True

    def mark_listed(self, reflected=True):
        """List (or ground) settings changed; recording is now pending.

        ``reflected`` is True when the editor values were just put into
        the list (add / update / load a list item into the editor).
        """
        if reflected:
            self.editor_dirty = False
        self.record_dirty = True

    def mark_editor_loaded(self):
        """Editor now mirrors the selected list item."""
        self.editor_dirty = False

    # -- execution ----------------------------------------------------------
    def set_running(self, running, live=False):
        self.running = bool(running)
        self.live = bool(running and live)

    # -- recording / disk ---------------------------------------------------
    def mark_recorded(self):
        """Entries written to the project; the file itself is not saved."""
        self.record_dirty = False
        self.awaiting_disk = True
        self.disk_saved = False

    def mark_disk_saved(self):
        """Project file save confirmed (e.g. QgsProject.projectSaved).

        Only the recorded snapshot reaches disk; unrecorded list changes
        and unreflected editor edits stay pending and keep showing.
        """
        if self.awaiting_disk:
            self.awaiting_disk = False
            self.disk_saved = True

    def mark_restored(self, disk_saved=False, recorded=True):
        """Settings were read back from the project entries.

        ``disk_saved`` is True only when the caller knows the project
        file on disk already holds these entries (just read from disk,
        or a named project with no unsaved changes).  ``recorded`` is
        False when the project held no Amenonu entries at all, so there
        is nothing waiting to be saved.
        """
        self.editor_dirty = False
        self.record_dirty = False
        self.awaiting_disk = bool(recorded and not disk_saved)
        self.disk_saved = bool(recorded and disk_saved)

    # -- derived views --------------------------------------------------------
    @property
    def unreflected(self):
        return self.editor_dirty

    @property
    def unrecorded(self):
        return self.record_dirty

    @property
    def phase(self):
        """Single headline phase, most urgent first."""
        if self.running:
            return "running"
        if self.editor_dirty:
            return "editing"
        if self.record_dirty:
            return "listed"
        if self.awaiting_disk:
            return "recorded"
        if self.disk_saved:
            return "saved"
        return "listed"

    def label(self):
        """Human-readable combined state for the dock."""
        parts = []
        if self.running:
            parts.append("実行中（ライブ）" if self.live else "実行中")
        if self.editor_dirty:
            parts.append("編集中（未反映）")
        if self.record_dirty:
            parts.append("一覧反映済み（未記録）")
        if self.awaiting_disk and self.record_dirty:
            parts.append("前回記録分はプロジェクト保存待ち")
        elif self.awaiting_disk:
            parts.append("QGISに記録済み（プロジェクト保存待ち）")
        elif self.disk_saved and not self.record_dirty:
            parts.append("ディスク保存済み")
        elif self.disk_saved:
            parts.append("記録分はディスク保存済み")
        if not parts:
            parts.append("変更なし")
        return "／".join(parts)


@dataclass
class RecordResult:
    ok: bool
    stage: str = ""          # backup / ground / analyses / verify
    rolled_back: bool = False
    message: str = ""


def _read(project, scope, key):
    value, ok = project.readEntry(scope, key, "")
    return value if ok else None


def _write(project, scope, key, value):
    try:
        return bool(project.writeEntry(scope, key, value))
    except Exception:
        return False


def _restore(project, scope, key, original):
    """Put one entry back to its original value (or absence)."""
    if original is None:
        remove = getattr(project, "removeEntry", None)
        if remove is None:
            return False
        try:
            return bool(remove(scope, key))
        except Exception:
            return False
    return _write(project, scope, key, original)


def record_settings(project, ground, analyses, backups=None, scope="Amenonu"):
    """Write ground + analyses entries, checking every write.

    ``backups`` maps entry key -> raw unreadable value that must be
    preserved under ``<key>_backup`` before anything is overwritten.
    On any failure the original entries are restored (kept) and the
    result is not ok, so callers must not show a success message.
    The stored format (groundV1 / analysesV1 JSON strings) is unchanged.
    """
    backups = backups or {}
    originals = {key: _read(project, scope, key)
                 for key in ("/groundV1", "/analysesV1")}
    for key, raw in backups.items():
        if not _write(project, scope, key + "_backup", raw):
            return RecordResult(
                False, "backup", True,
                "元の設定を退避できなかったため、記録を中止しました。元の設定はそのまま残っています。")
    written = []
    for key, value, stage in (("/groundV1", ground, "ground"),
                              ("/analysesV1", analyses, "analyses")):
        if not _write(project, scope, key, value):
            rolled = all(_restore(project, scope, done, originals[done])
                         for done in written)
            # The failed entry is normally untouched; verify by reading
            # back, and only rewrite when it actually changed.
            if _read(project, scope, key) != originals[key]:
                rolled = _restore(project, scope, key, originals[key]) and rolled
            return RecordResult(
                False, stage, rolled,
                "設定をQGISに記録できませんでした。"
                + ("元の設定に戻しました。" if rolled else
                   "元の設定への復元にも失敗しました。プロジェクトを保存せずに閉じると元の設定を保てます。"))
        written.append(key)
    # Read back: a reported success with different content is a failure.
    if (_read(project, scope, "/groundV1") != ground
            or _read(project, scope, "/analysesV1") != analyses):
        rolled = all(_restore(project, scope, key, originals[key]) for key in written)
        return RecordResult(
            False, "verify", rolled,
            "記録内容を確認できなかったため、記録を取り消しました。"
            + ("元の設定に戻しました。" if rolled else
               "元の設定への復元にも失敗しました。プロジェクトを保存せずに閉じると元の設定を保てます。"))
    return RecordResult(True)
