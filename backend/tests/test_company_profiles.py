import asyncio
from types import SimpleNamespace

import pytest
from bson import ObjectId
from fastapi import HTTPException

from app.routers.companies import create_company, list_my_companies, set_company_status, update_company
from app.schemas.recruiter import CompanyProfileUpdate
from app.services.company_profiles import resolve_recruiter_company


class FakeCursor:
    def __init__(self, items):
        self.items = items

    def sort(self, *_args):
        return self

    async def to_list(self, length):
        return self.items[:length]


class FakeCompanies:
    def __init__(self, items):
        self.items = items

    def find(self, query):
        return FakeCursor([
            company for company in self.items
            if company.get("recruiter_id") == query.get("recruiter_id")
            and (query.get("status", {}).get("$ne") != "paused" or company.get("status", "active") != "paused")
        ])

    async def find_one(self, query):
        return next((company for company in self.items if all(company.get(key) == value for key, value in query.items())), None)

    async def insert_one(self, company):
        self.items.append(company)
        return SimpleNamespace(inserted_id=company["_id"])

    async def update_one(self, query, update):
        company = await self.find_one(query)
        if not company:
            return SimpleNamespace(matched_count=0)
        company.update(update.get("$set", {}))
        for key in update.get("$unset", {}):
            company.pop(key, None)
        return SimpleNamespace(matched_count=1)


class FakeDatabase:
    def __init__(self, companies):
        self.companies = FakeCompanies(companies)


def test_one_active_company_remains_a_backward_compatible_default():
    recruiter_id = "recruiter-1"
    company = {"_id": ObjectId(), "recruiter_id": recruiter_id, "company_name": "One Co"}
    result = asyncio.run(resolve_recruiter_company(FakeDatabase([company]), recruiter_id))
    assert result["company_name"] == "One Co"


def test_multiple_active_companies_require_an_explicit_selection():
    recruiter_id = "recruiter-1"
    companies = [
        {"_id": ObjectId(), "recruiter_id": recruiter_id, "company_name": "First"},
        {"_id": ObjectId(), "recruiter_id": recruiter_id, "company_name": "Second", "status": "active"},
    ]
    async def run():
        with pytest.raises(HTTPException) as error:
            await resolve_recruiter_company(FakeDatabase(companies), recruiter_id)
        assert error.value.status_code == 422
        return await resolve_recruiter_company(FakeDatabase(companies), recruiter_id, str(companies[1]["_id"]))
    selected = asyncio.run(run())
    assert selected["company_name"] == "Second"


def test_paused_company_cannot_be_selected_for_a_new_job():
    recruiter_id = "recruiter-1"
    company = {"_id": ObjectId(), "recruiter_id": recruiter_id, "company_name": "Paused Co", "status": "paused"}
    async def run():
        with pytest.raises(HTTPException) as error:
            await resolve_recruiter_company(FakeDatabase([company]), recruiter_id, str(company["_id"]))
        assert error.value.status_code == 409
    asyncio.run(run())


def test_existing_job_may_keep_its_paused_company_and_foreign_company_is_hidden():
    recruiter_id = "recruiter-1"
    paused = {"_id": ObjectId(), "recruiter_id": recruiter_id, "company_name": "Paused Co", "status": "paused"}
    foreign = {"_id": ObjectId(), "recruiter_id": "another-recruiter", "company_name": "Foreign Co", "status": "active"}
    database = FakeDatabase([paused, foreign])
    async def run():
        assert await resolve_recruiter_company(database, recruiter_id, str(paused["_id"]), allow_paused_id=str(paused["_id"])) == paused
        with pytest.raises(HTTPException) as error:
            await resolve_recruiter_company(database, recruiter_id, str(foreign["_id"]))
        assert error.value.status_code == 404
    asyncio.run(run())


def test_company_profile_crud_and_pause_are_independent():
    async def run():
        recruiter_id = ObjectId()
        user = {"_id": recruiter_id, "email": "recruiter@example.com"}
        database = FakeDatabase([])
        first = await create_company(CompanyProfileUpdate(company_name="Northstar", website="https://northstar.example", industry="Software"), user, database)
        second = await create_company(CompanyProfileUpdate(company_name="Juniper", industry="Healthcare"), user, database)
        assert first["status"] == second["status"] == "active"
        profiles = await list_my_companies(user, database)
        assert {profile["company_name"] for profile in profiles} == {"Northstar", "Juniper"}

        edited = await update_company(first["id"], CompanyProfileUpdate(company_name="Northstar Labs"), user, database)
        assert edited["company_name"] == "Northstar Labs"
        await set_company_status(first["id"], {"status": "paused"}, user, database)

        remaining = await list_my_companies(user, database)
        by_name = {profile["company_name"]: profile for profile in remaining}
        assert by_name["Northstar Labs"]["status"] == "paused"
        assert by_name["Juniper"]["status"] == "active"

    asyncio.run(run())
