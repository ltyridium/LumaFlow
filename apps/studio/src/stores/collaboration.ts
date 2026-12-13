import { displayPath, tr } from "./preferences";

export interface SessionInfo {
  dir: string;
  cli: string | null;
}

export interface Session extends SessionInfo {
  mode: "ai" | "script";
  checked: boolean;
}

// Agents may start each command in a fresh shell outside the Studio directory.
export function sessionInstructions(session: SessionInfo) {
  const dir = displayPath(session.dir);
  const windows = /^(?:[a-z]:\\|\\\\)/i.test(dir);
  const quote = (path: string) =>
    "'" + (windows ? path.replace(/['‘’‚‛]/g, "'$&") : path.replaceAll("'", "'\\''")) + "'";
  const cli = session.cli ? (windows ? "& " : "") + quote(displayPath(session.cli)) : "lumaflow";
  const command = cli + " studio --session " + quote(dir) + " status";
  const shell = windows ? "PowerShell" : "sh";
  const prompt = [
    tr(
      "请用本机 LumaFlow CLI 协作，先用 " +
        shell +
        " 运行下面的命令。若没有附带任务，只回复工程名、播放状态和硬件输出状态（connected）。",
      "Work with my local LumaFlow CLI. Run this command in " +
        shell +
        " first. If there is no task, report only the project name, playback and hardware output (connected).",
    ),
    command,
    tr(
      "在本次对话中沿用上面的程序和 --session 路径。确认 mode 为 ai，按需把 status 换成 read。收到明确的编辑任务后，先用 apply patch.json --dry-run 校验，再在工程未变、已暂停且硬件已断开时用 apply patch.json 直接修改，核对结果。不要另写 .luma、保存、解锁或控制播放和硬件。",
      "Reuse these executable and --session paths throughout this chat. Check mode is ai. Replace status with read as needed. For requested edits, validate with apply patch.json --dry-run, then use apply patch.json on the unchanged, paused project with hardware disconnected. Verify the result. Do not edit .luma on disk, save, unlock or control playback or hardware.",
    ),
    tr(
      "需要编排时先用这条命令读取内置说明，补丁格式可加 --schema。",
      "For editing, read the built-in guide with this command. Add --schema for patch syntax.",
    ),
    cli + " guide",
  ].join("\n");
  return { dir, shell, command, prompt };
}
