import { expect, it } from "vitest";
import { parseCsv, VaultCsvError, vaultCsvGroups, vaultLoginsFromCsv } from "./vault-csv.ts";

it("parses quoted fields, doubled quotes, embedded newlines, CRLF and a BOM", () => {
  expect(parseCsv('﻿a,b\r\n"x, ""y""","line\nbreak"\r\n\r\n')).toEqual([["a", "b"], ['x, "y"', "line\nbreak"]]);
});

it("reads the export formats of common password managers", () => {
  const exports = {
    chrome: "name,url,username,password,note\nExample,https://example.com/login,alex@example.com,p1,secret note",
    firefox: 'url,username,password,httpRealm,formActionOrigin,guid,timeCreated\n"https://example.com","alex@example.com","p1",,"",{a},1',
    bitwarden: "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n,,login,Example,,,0,https://example.com,alex@example.com,p1,otpseed",
    onePassword: "Title,Url,Username,Password,Notes,OTPAuth\nExample,example.com,alex@example.com,p1,,",
    dashlane: "username,username2,username3,title,password,note,url,category,otpSecret\nalex@example.com,,,Example,p1,,http://example.com,,",
  };
  for (const csv of Object.values(exports)) {
    const { logins, skipped } = vaultLoginsFromCsv(csv);
    expect(skipped).toBe(0);
    expect(logins).toEqual([expect.objectContaining({ kind: "login", website: "https://example.com", username: "alex@example.com", password: "p1", hints: "", botIds: [] })]);
    // notes and one-time-code seeds are never carried over
    expect(JSON.stringify(logins)).not.toMatch(/secret note|otpseed/);
  }
});

it("skips rows it cannot save and refuses a file without the needed columns", () => {
  const csv = "type,name,url,username,password\nlogin,,https://a.example.com,alex,p1\nnote,Secure note,,,\nlogin,No user,https://b.example.com,,p2\nlogin,App,androidapp://com.example,alex,p3";
  const { logins, skipped } = vaultLoginsFromCsv(csv);
  expect(logins.map((l) => [l.label, l.website])).toEqual([["a.example.com", "https://a.example.com"]]);
  expect(skipped).toBe(3);
  expect(() => vaultLoginsFromCsv("title,notes\nA,B")).toThrow(VaultCsvError);
});

it("lists the vaults or tags in an export and imports only the one picked", () => {
  const csv = 'Title,Url,Username,Password,Tags\nA,a.example.com,alex,p1,"Shared with Grok,Work"\nB,b.example.com,alex,p2,Personal\nC,c.example.com,alex,p3,Shared with Grok';
  expect(vaultCsvGroups(csv)).toEqual([{ name: "Personal", count: 1 }, { name: "Shared with Grok", count: 2 }, { name: "Work", count: 1 }]);
  const { logins, skipped } = vaultLoginsFromCsv(csv, "Shared with Grok");
  expect(logins.map((l) => l.website)).toEqual(["https://a.example.com", "https://c.example.com"]);
  expect(skipped).toBe(0);
  expect(vaultLoginsFromCsv(csv).logins).toHaveLength(3);
  expect(vaultCsvGroups("name,url,username,password\nA,a.example.com,alex,p1")).toEqual([]);
});
