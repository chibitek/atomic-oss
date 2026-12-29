import { expect, it } from "vitest";
import { msvcDevCmdArgs, parseWindowsEnvironment } from "./build-windows-msvc-env.mjs";

it("keeps compiler paths and values without duplicate case-insensitive environment keys", () => {
  const parsed = parseWindowsEnvironment("Path=C:\\VC\\bin;C:\\Windows\r\nINCLUDE=C:\\VC\\include\r\nVALUE=a=b\r\n=C:=ignored\r\n", { PATH: "old", TEMP: "temporary" });
  expect(parsed).toEqual({ Path: "C:\\VC\\bin;C:\\Windows", INCLUDE: "C:\\VC\\include", VALUE: "a=b", TEMP: "temporary" });
});

it("wraps the VsDevCmd.bat call in outer quotes for cmd.exe /d /s /c with verbatim arguments", () => {
  const terminal = "C:\\Program Files (x86)\\Microsoft Visual Studio\\2022\\BuildTools\\Common7\\Tools\\VsDevCmd.bat";
  expect(msvcDevCmdArgs(terminal)).toEqual([
    "/d", "/s", "/c",
    `"call "${terminal}" -no_logo -arch=x64 -host_arch=x64 >nul && set"`,
  ]);
});
