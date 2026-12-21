from __future__ import annotations
from datetime import date
from enum import StrEnum
from typing import Any, Protocol
from pydantic import BaseModel, ConfigDict, Field

class Strict(BaseModel):
    model_config = ConfigDict(extra='forbid', str_strip_whitespace=True)

class State(StrEnum):
    standby='standby'; unlocking='unlocking'; connecting='connecting'; listening='listening'
    thinking='thinking'; speaking='speaking'; interrupted='interrupted'; muted='muted'
    reconnecting='reconnecting'; sleeping='sleeping'; disconnected='disconnected'; error='error'

class MemoryInput(Strict):
    title: str = Field(min_length=1, max_length=300)
    content: str = Field(min_length=1, max_length=30000)
    category: str = 'prefs'
    project_id: str | None = None
    device_id: str | None = None
    source_conversation_id: str | None = None
    source_message_id: str | None = None
    status: str = Field(default='confirmed', pattern='^(confirmed|inferred|pending|archived)$')
    confidence: float | None = Field(default=None, ge=0, le=1)
    metadata: dict[str, Any] = Field(default_factory=dict)

class MemoryUpdate(Strict):
    id: str
    version: int = Field(ge=1)
    content: str | None = Field(default=None, min_length=1, max_length=30000)
    title: str | None = Field(default=None, min_length=1, max_length=300)
    status: str | None = Field(default=None, pattern='^(confirmed|inferred|pending|archived)$')

class EntityInput(Strict):
    name: str = Field(min_length=1, max_length=300)
    aliases: list[str] = Field(default_factory=list, max_length=50)
    category: str = 'Personal'
    description: str = Field(default='', max_length=30000)
    status: str = Field(default='Idea', pattern='^(Idea|Active|Paused|Archived)$')
    milestone: str | None = None
    manufacturer: str | None = None
    brand: str | None = None
    model_number: str | None = None
    serial_number: str | None = None
    purchase_date: date | None = None
    purchase_price: float | None = Field(default=None, ge=0)
    currency: str | None = None
    retailer: str | None = None
    invoice_reference: str | None = None
    notes: str | None = None
    custom_fields: dict[str, Any] = Field(default_factory=dict)

class EntityUpdate(EntityInput):
    id: str
    version: int = Field(ge=1)

class WarrantyInput(Strict):
    device_id: str
    coverage: str = Field(min_length=1, max_length=3000)
    provider: str | None = None
    start_date: date | None = None
    expiry_date: date | None = None
    duration_months: int | None = Field(default=None, ge=1, le=1200)
    assumption: str | None = None

class EntryInput(Strict):
    entity_id: str
    section: str = Field(min_length=1, max_length=100)
    title: str = Field(min_length=1, max_length=300)
    content: str = Field(default='', max_length=30000)
    status: str | None = None

class Query(Strict):
    query: str = Field(default='', max_length=1000)
    project_id: str | None = None
    include_archived: bool = False
    limit: int = Field(default=50, ge=1, le=100)

class Identifier(Strict):
    id: str

class CategoryInput(Strict):
    id: str = Field(pattern='^[a-z][a-z0-9_-]{0,49}$')
    name: str = Field(min_length=1, max_length=100)

class Settings(Strict):
    initialized: bool = False
    user_name: str = Field(default='', max_length=100)
    start_standby: bool = True
    language: str = 'English (US)'
    mode: str = Field(default='Voice', pattern='^(Voice|Text)$')
    microphone: int | None = None
    speaker: int | None = None
    microphone_allowed: bool = False
    model: str = Field(default='gemini-4-live', max_length=200)
    voice: str = Field(default='Charon', max_length=200)
    sensitivity: float = Field(default=.6, ge=.05, le=.99)
    wakeword_enabled: bool = False
    auto_extract: bool = True
    retention_days: int | None = Field(default=None, ge=1, le=3650)
    idle_minutes: int | None = Field(default=2, ge=1, le=120)
    interruptions: bool = True
    echo_gate: bool = True
    reduced_motion: bool = False
    animation: str = Field(default='Full', pattern='^(Full|Subtle)$')
    brightness: int = Field(default=75, ge=0, le=100)
    transcript: bool = False
    terminal_enabled: bool = False
    terminal_directory: str = Field(default='', max_length=2000)
    context_budget: int = Field(default=10000, ge=1000, le=30000)

class RPC(Strict):
    action: str = Field(max_length=100)
    params: dict[str, Any] = Field(default_factory=dict)
    request_id: str | None = Field(default=None, max_length=200)

class ToolResult(Strict):
    ok: bool
    data: Any = None
    error: str | None = None

class ExecutionProvider(Protocol):
    async def capabilities(self) -> list[str]: ...
    async def submit(self, task: dict, permission_token: str) -> str: ...
    async def status(self, task_id: str) -> dict: ...
    async def cancel(self, task_id: str) -> None: ...

class EmbeddingProvider(Protocol):
    async def embed(self, texts: list[str]) -> list[list[float]]: ...
