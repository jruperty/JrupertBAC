# Tests for owner-set per-account capability flags: can_load_models + sandbox_enabled.
import sqlite3
import sys
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[1]
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))


@pytest.fixture
def auth_db(tmp_path, monkeypatch):
    from auth import storage

    monkeypatch.setattr(storage, "DB_PATH", tmp_path / "auth.db")
    # A fresh path means a fresh schema cache entry; drop any stale identity from a previous run.
    storage._auth_schema_ready.clear()
    conn = storage.get_connection()
    conn.execute(
        "INSERT INTO auth_user (username, password_salt, password_hash, jwt_secret, "
        "account_id, role, is_active, created_at) "
        "VALUES ('owner', 's', 'h', 'j', 'owner', 'owner', 1, '2026-01-01'), "
        "('bob', 's', 'h', 'j', 'acct-bob', 'user', 1, '2026-01-01')"
    )
    conn.commit()
    conn.close()
    yield tmp_path / "auth.db"
    storage._auth_schema_ready.clear()


@pytest.fixture
def bob_context():
    from utils.account_context import AccountContext, bind_account, reset_account

    token = bind_account(AccountContext("acct-bob", "bob", "user"))
    yield
    reset_account(token)


class TestMigration:
    def test_existing_db_gains_columns_with_defaults(self, tmp_path, monkeypatch):
        # Simulate a pre-feature install: old schema, one row, no permission columns.
        from auth import storage

        db = tmp_path / "auth.db"
        legacy = sqlite3.connect(db)
        legacy.execute(
            "CREATE TABLE auth_user (id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, "
            "password_salt TEXT NOT NULL, password_hash TEXT NOT NULL, jwt_secret TEXT NOT NULL, "
            "must_change_password INTEGER NOT NULL DEFAULT 0)"
        )
        legacy.execute(
            "INSERT INTO auth_user (username, password_salt, password_hash, jwt_secret) "
            "VALUES ('bob', 's', 'h', 'j')"
        )
        legacy.commit()
        legacy.close()
        monkeypatch.setattr(storage, "DB_PATH", db)
        storage._auth_schema_ready.clear()
        conn = storage.get_connection()
        columns = {row[1] for row in conn.execute("PRAGMA table_info(auth_user)")}
        row = conn.execute(
            "SELECT account_id, can_load_models, sandbox_enabled FROM auth_user "
            "WHERE username = 'bob'"
        ).fetchone()
        account_id = row[0]
        conn.close()
        storage._auth_schema_ready.clear()
        assert {"account_id", "can_load_models", "sandbox_enabled"} <= columns
        assert tuple(row[1:]) == (1, 1)
        assert storage.account_permissions(account_id) == (True, True, True, True, True)


class TestStorage:
    def test_migration_adds_permission_columns(self, auth_db):
        conn = sqlite3.connect(auth_db)
        columns = {row[1] for row in conn.execute("PRAGMA table_info(auth_user)")}
        conn.close()
        assert "can_load_models" in columns
        assert "sandbox_enabled" in columns

    def test_permissions_default_on(self, auth_db):
        from auth import storage

        assert storage.account_permissions("acct-bob") == (True, True, True, True, True)

    def test_owner_is_never_restricted(self, auth_db):
        from auth import storage

        storage.set_account_permissions("acct-bob", False, False)
        assert storage.account_permissions("owner") == (True, True, True, True, True)

    def test_set_permissions_roundtrip(self, auth_db):
        from auth import storage

        result = storage.set_account_permissions("acct-bob", False, True)
        assert result["can_load_models"] is False
        assert result["sandbox_enabled"] is True
        assert storage.account_permissions("acct-bob") == (False, True, True, True, True)

    def test_file_uploads_flag_roundtrip(self, auth_db):
        from auth import storage

        result = storage.set_account_permissions(
            "acct-bob", True, True, True, True, False,
        )
        assert result["file_uploads_enabled"] is False
        assert storage.account_permissions("acct-bob") == (True, True, True, True, False)
        # Re-enabling restores the default.
        storage.set_account_permissions("acct-bob", True, True, True, True, True)
        assert storage.account_permissions("acct-bob") == (True, True, True, True, True)

    def test_public_account_exposes_flags(self, auth_db):
        from auth import storage

        # Routes always feed _public_account full rows (SELECT *), as list_accounts does.
        accounts = {a["username"]: a for a in storage.list_accounts()}
        assert accounts["bob"]["can_load_models"] is True
        assert accounts["bob"]["sandbox_enabled"] is True
        assert accounts["owner"]["can_load_models"] is True
        assert accounts["owner"]["sandbox_enabled"] is True


class TestModelLoadingGate:
    def test_disabled_blocks_require_model_access(self, auth_db, bob_context, monkeypatch):
        from fastapi import HTTPException

        from auth import storage
        from hub.services.models import account_access

        monkeypatch.setattr(storage, "account_permissions", lambda account_id: (False, True))
        with pytest.raises(HTTPException) as exc:
            account_access.require_model_access("unsloth/Qwen3-4B-GGUF")
        assert exc.value.status_code == 403

    def test_enabled_does_not_block_for_permission(self, auth_db, bob_context, monkeypatch):
        from auth import storage
        from hub.services.models import account_access

        monkeypatch.setattr(storage, "account_permissions", lambda account_id: (True, True))
        assert account_access.model_loading_allowed() is True

    def test_owner_context_always_allowed(self, auth_db, monkeypatch):
        from hub.services.models import account_access

        # Default context is the owner; no monkeypatching needed.
        assert account_access.model_loading_allowed() is True

    def test_disabled_blocks_require_model_allowed(self, auth_db, bob_context, monkeypatch):
        from fastapi import HTTPException

        from auth import storage
        from hub.services.models import account_access

        monkeypatch.setattr(storage, "account_permissions", lambda account_id: (False, True))
        with pytest.raises(HTTPException) as exc:
            account_access.require_model_allowed("unsloth/Qwen3-4B-GGUF")
        assert exc.value.status_code == 403


class TestSandboxGate:
    def test_disabled_reports_block_for_os_tools(self, auth_db, bob_context, monkeypatch):
        from auth import storage
        from state import tool_policy

        monkeypatch.setattr(storage, "account_permissions", lambda account_id: (True, False))
        assert tool_policy.account_sandbox_enabled() is False
        assert tool_policy.os_tool_block_message("python") is not None
        assert tool_policy.os_tool_block_message("terminal") is not None

    def test_non_os_tools_never_blocked(self, auth_db, bob_context, monkeypatch):
        from auth import storage
        from state import tool_policy

        monkeypatch.setattr(storage, "account_permissions", lambda account_id: (True, False))
        assert tool_policy.os_tool_block_message("web_search") is None

    def test_enabled_allows_os_tools(self, auth_db, bob_context, monkeypatch):
        from auth import storage
        from state import tool_policy

        monkeypatch.setattr(storage, "account_permissions", lambda account_id: (True, True))
        assert tool_policy.account_sandbox_enabled() is True
        assert tool_policy.os_tool_block_message("python") is None

    def test_owner_context_never_blocked(self, auth_db, monkeypatch):
        from state import tool_policy

        assert tool_policy.account_sandbox_enabled() is True
        assert tool_policy.os_tool_block_message("python") is None

    def test_unreadable_store_fails_closed(self, auth_db, bob_context, monkeypatch):
        from auth import storage
        from state import tool_policy

        def boom(account_id):
            raise sqlite3.OperationalError("disk I/O error")

        monkeypatch.setattr(storage, "account_permissions", boom)
        assert tool_policy.account_sandbox_enabled() is False
        assert tool_policy.os_tool_block_message("terminal") is not None


class TestSharedOwnerResident:
    """The chat model the owner loaded is shared with every account: visible and chat-able
    even with can_load_models off. An owner-set allowlist still refuses it; control (stop/unload)
    belongs to the owner's sharers or to any account with model-loading rights."""

    REF = "unsloth/shared-gguf"

    @pytest.fixture
    def owner_resident(self, auth_db, monkeypatch):
        from hub.services.models import account_access

        monkeypatch.setattr(
            account_access, "_resident_accounts", {"chat": ("owner", frozenset({self.REF}))}
        )
        monkeypatch.setattr(account_access, "_resident_sharers", {})
        monkeypatch.setattr(account_access, "_allowlists", {})
        return self.REF

    def test_visible_to_basic_user(self, auth_db, bob_context, owner_resident):
        from hub.services.models import account_access

        assert account_access.resident_hidden("chat", self.REF) is False

    def test_chat_with_it_allowed_while_loading_disabled(
        self, auth_db, bob_context, owner_resident, monkeypatch
    ):
        from auth import storage
        from hub.services.models import account_access

        monkeypatch.setattr(storage, "account_permissions", lambda account_id: (False, True))
        account_access.require_model_access(self.REF)  # must not raise

    def test_other_models_still_blocked_while_loading_disabled(
        self, auth_db, bob_context, owner_resident, monkeypatch
    ):
        from fastapi import HTTPException

        from auth import storage
        from hub.services.models import account_access

        monkeypatch.setattr(storage, "account_permissions", lambda account_id: (False, True))
        with pytest.raises(HTTPException) as exc:
            account_access.require_model_access("someone/other-model")
        assert exc.value.status_code == 403

    def test_allowlist_still_refuses_it(self, auth_db, bob_context, owner_resident, monkeypatch):
        from fastapi import HTTPException

        from auth import storage
        from hub.services.models import account_access

        monkeypatch.setattr(storage, "account_model_allowlist", lambda account_id: ("other/*",))
        with pytest.raises(HTTPException):
            account_access.require_model_access(self.REF)
        assert account_access.resident_hidden("chat", self.REF) is True

    def test_non_sharer_cannot_control_it(self, auth_db, bob_context, owner_resident, monkeypatch):
        from fastapi import HTTPException

        from auth import storage
        from hub.services.models import account_access

        monkeypatch.setattr(storage, "account_permissions", lambda account_id: (False, True))
        with pytest.raises(HTTPException) as exc:
            account_access.require_resident_control("chat", self.REF)
        assert exc.value.status_code == 404

    def test_loading_enabled_allows_control(self, auth_db, bob_context, owner_resident):
        # Bob defaults to can_load_models=1: an account with loading rights may control the
        # shared owner resident even without having joined it.
        from hub.services.models import account_access

        account_access.require_resident_control("chat", self.REF)  # must not raise

    def test_sharer_keeps_control(self, auth_db, bob_context, owner_resident):
        from hub.services.models import account_access

        account_access._resident_sharers["chat"] = {"acct-bob"}
        account_access.require_resident_control("chat", self.REF)  # must not raise

    def test_owner_unaffected(self, auth_db, owner_resident):
        from hub.services.models import account_access

        assert account_access.resident_hidden("chat", self.REF) is False
        account_access.require_resident_control("chat", self.REF)

    def test_basic_user_joining_the_owner_resident(self, auth_db, bob_context, owner_resident):
        from hub.services.models import account_access

        assert account_access.joins_resident_runtime("chat", self.REF) is True


class TestDisabledSections:
    """Per-account sidebar/menu section switches: storage round-trip and owner exemption."""

    def test_round_trips_sections(self, auth_db):
        from auth import storage

        storage.set_account_disabled_sections("acct-bob", ["train", "hub", "train"])
        assert storage.account_disabled_sections("acct-bob") == frozenset({"train", "hub"})
        accounts = {a["username"]: a for a in storage.list_accounts()}
        assert accounts["bob"]["disabled_sections"] == ["hub", "train"]
        assert accounts["owner"]["disabled_sections"] == []

    def test_owner_never_restricted(self, auth_db):
        from auth import storage

        # The owner is exempt at read time; a write is rejected, so just assert the read.
        assert storage.account_disabled_sections("owner") == frozenset()

    def test_empty_clears(self, auth_db):
        from auth import storage

        storage.set_account_disabled_sections("acct-bob", ["train"])
        storage.set_account_disabled_sections("acct-bob", [])
        assert storage.account_disabled_sections("acct-bob") == frozenset()


class TestDisabledTools:
    """Per-account tool switches: storage, the public row, and the policy gate."""

    def test_default_empty_and_roundtrip(self, auth_db):
        from auth import storage

        assert storage.account_disabled_tools("acct-bob") == frozenset()
        storage.set_account_disabled_tools("acct-bob", ["web_search", "web_search", 42, "edit_file"])
        assert storage.account_disabled_tools("acct-bob") == frozenset({"web_search", "edit_file"})

    def test_owner_unrestricted(self, auth_db):
        from auth import storage

        assert storage.account_disabled_tools("owner") == frozenset()

    def test_public_account_exposes_list(self, auth_db):
        from auth import storage

        storage.set_account_disabled_tools("acct-bob", ["web_search"])
        accounts = {a["username"]: a for a in storage.list_accounts()}
        assert accounts["bob"]["disabled_tools"] == ["web_search"]
        assert accounts["owner"]["disabled_tools"] == []

    def test_block_message_for_disabled_tool(self, auth_db, bob_context):
        from auth import storage
        from state.tool_policy import TOOL_DISABLED_MESSAGE, account_tool_block_message

        storage.set_account_disabled_tools("acct-bob", ["web_search"])
        assert (
            account_tool_block_message("web_search")
            == TOOL_DISABLED_MESSAGE.format(tool="web_search")
        )
        assert account_tool_block_message("edit_file") is None

    def test_owner_never_restricted(self, auth_db):
        from state.tool_policy import account_disabled_tool_names, account_tool_block_message

        assert account_disabled_tool_names() == frozenset()
        assert account_tool_block_message("web_search") is None

    def test_unreadable_store_widens_nothing(self, auth_db, bob_context, monkeypatch):
        from auth import storage
        from state.tool_policy import account_disabled_tool_names, account_tool_block_message

        def boom(account_id):
            raise sqlite3.OperationalError("disk I/O error")

        monkeypatch.setattr(storage, "account_disabled_tools", boom)
        assert account_disabled_tool_names() == frozenset()
        assert account_tool_block_message("web_search") is None

    def test_search_flag_blocks_web_search(self, auth_db, bob_context):
        from auth import storage
        from state.tool_policy import account_disabled_tool_names

        storage.set_account_permissions("acct-bob", True, True, False, True)
        names = account_disabled_tool_names()
        assert "web_search" in names
        assert "python" not in names

    def test_code_tools_flag_blocks_the_group(self, auth_db, bob_context):
        from auth import storage
        from state.tool_policy import account_disabled_tool_names

        storage.set_account_permissions("acct-bob", True, True, True, False)
        names = account_disabled_tool_names()
        assert {"python", "terminal", "edit_file", "view_image"} <= names
        assert "web_search" not in names

    def test_flags_default_on_and_owner_unrestricted(self, auth_db, bob_context):
        from auth import storage
        from state.tool_policy import account_disabled_tool_names

        assert storage.account_permissions("acct-bob")[2:4] == (True, True)
        assert account_disabled_tool_names() == frozenset()

    def test_request_tools_hide_disabled(self, auth_db, bob_context, monkeypatch):
        """The chat request's tool list drops the account's disabled tools entirely."""
        import asyncio

        from auth import storage
        from routes.inference import _select_request_tools
        from models.inference import ChatCompletionRequest

        storage.set_account_disabled_tools("acct-bob", ["web_search"])
        payload = ChatCompletionRequest(model="test", messages=[])
        tools = asyncio.run(
            _select_request_tools(payload, tools_on = True, mcp_allowed = False)
        )
        names = {tool["function"]["name"] for tool in tools}
        assert "web_search" not in names
        assert {"edit_file", "terminal"} <= names