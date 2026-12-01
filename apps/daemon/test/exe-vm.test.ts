import { expect, test } from "bun:test";
import { exeVm } from "../src/machines";

test("an exe.dev VM is known by its host, in each form ssh takes; any other host is not one", () => {
  expect(exeVm("oai-pipeline.exe.xyz")).toBe("oai-pipeline");
  expect(exeVm("exedev@lemma.exe.xyz")).toBe("lemma");
  expect(exeVm("vm+tool-workers@vm.exe.xyz")).toBe("tool-workers");
  expect(exeVm("Lemma.EXE.xyz")).toBe("lemma");
  // The front door itself, look-alikes and other hosts.
  expect(exeVm("vm.exe.xyz")).toBeNull();
  expect(exeVm("exe.dev")).toBeNull();
  expect(exeVm("lemma.exe.xyz.evil.example")).toBeNull();
  expect(exeVm("dev-box.example.com")).toBeNull();
  expect(exeVm("mac")).toBeNull();
});
