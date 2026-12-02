"""Local, owner-scoped project structure and the installed MCP tool catalog."""
from uuid import UUID

from fastapi import APIRouter, HTTPException
from pydantic import field_validator

from app.api.workbench import DB, Owner
from app.api.workbench_projects import SaveProject, owned
from app.schemas.workbench import Input
from app.services.project_structure import project_structure

router = APIRouter(prefix='/api/projects')


class StructureInput(Input):
    files: dict[str, str]
    path: str

    @field_validator('files')
    @classmethod
    def bounded_files(cls, value):
        return SaveProject.bounded_files(value)


@router.post('/{id}/structure')
async def structure(id: UUID, payload: StructureInput, owner: Owner, db: DB):
    await owned(db, owner, id)
    if payload.path not in payload.files:
        raise HTTPException(422, '当前文件不在项目中。')
    return project_structure(payload.files)


@router.get('/{id}/tools')
async def tool_catalog(id: UUID, owner: Owner, db: DB):
    await owned(db, owner, id)
    from app.services.project_mcp import inspect_registry
    return await inspect_registry()
