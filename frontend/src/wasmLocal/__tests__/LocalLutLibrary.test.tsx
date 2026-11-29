import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { translations } from "../../i18n/translations";
import { useConverterStore } from "../../stores/converter";
import LocalLutLibrary from "../LocalLutLibrary";
import { resetLocalLutLibraryStore, useLocalLutLibraryStore } from "../localLutLibraryStore";
import { clearLocalLutLibrary, listLocalLuts } from "../localLutStorage";
import { setLocalLutBridgeRunnerForTests } from "../localLutBridge";
import { runLutBridgeInPython } from "./localLutPython";

const zh = (key: keyof typeof translations): string => translations[key].zh;

function fixture(relative: string): { name: string; bytes: Uint8Array } {
  const path = fileURLToPath(new URL(relative, import.meta.url));
  return { name: basename(path), bytes: new Uint8Array(readFileSync(path)) };
}

function fileFrom(input: { name: string; bytes: Uint8Array }): File {
  return new File([input.bytes], input.name);
}

async function openLibrary(): Promise<void> {
  fireEvent.click(screen.getByTestId("local-lut-open"));
  await screen.findByRole("dialog");
}

async function upload(file: File): Promise<void> {
  fireEvent.change(screen.getByTestId("local-lut-file-input"), {
    target: { files: [file] },
  });
}

describe("LocalLutLibrary", () => {
  beforeEach(async () => {
    resetLocalLutLibraryStore();
    setLocalLutBridgeRunnerForTests((fileName, bytes, requireRuntime) =>
      runLutBridgeInPython(fileName, new Uint8Array(bytes), requireRuntime),
    );
    await clearLocalLutLibrary();
    useConverterStore.setState({
      source_version: "material",
      localLutId: "",
      lut_name: "",
      lut_names: [],
    });
  });

  it("imports an NPY LUT, shows metadata, persists across remount and deletes it", async () => {
    const input = fixture(
      "../../../../tests/fixtures/frozen_assets/luts/4c/Aliz&PLA&4色CMYW&20260223.npy",
    );
    const { unmount } = render(<LocalLutLibrary />);
    await waitFor(() => expect(useLocalLutLibraryStore.getState().loaded).toBe(true));

    await openLibrary();
    expect(await screen.findByTestId("local-lut-empty")).toBeInTheDocument();
    await upload(fileFrom(input));

    expect(await screen.findByTestId("local-lut-item")).toBeInTheDocument();
    expect(screen.getByTestId("local-lut-success")).toHaveTextContent(
      zh("local_lut_import_success").replace("{name}", input.name.replace(/\.npy$/, "")),
    );
    expect(screen.getByText("4-Color (CMYW)")).toBeInTheDocument();
    expect(screen.getByText("1024")).toBeInTheDocument();
    expect(screen.getAllByTestId("local-lut-swatches")[0]?.children).toHaveLength(12);
    expect(await listLocalLuts()).toHaveLength(1);

    unmount();
    resetLocalLutLibraryStore();
    render(<LocalLutLibrary />);
    await waitFor(() => expect(useLocalLutLibraryStore.getState().loaded).toBe(true));
    expect(screen.getByTestId("local-lut-open")).toHaveTextContent(
      `${zh("local_lut_open")} (1)`,
    );
    await openLibrary();
    expect(await screen.findByTestId("local-lut-item")).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: zh("local_lut_delete") }),
    );
    await waitFor(() => expect(screen.queryByTestId("local-lut-item")).toBeNull());
    expect(await screen.findByTestId("local-lut-empty")).toBeInTheDocument();
    expect(await listLocalLuts()).toEqual([]);
  });

  it.each([
    [
      "../../../../tests/fixtures/frozen_assets/luts/6c/Aliz&PLA&CMYW&品红-青-黄-绿-白-黑&20260223.npy",
      "6-Color (CMYWGK 1296)",
      "1296",
    ],
    [
      "../../../../tests/fixtures/frozen_assets/luts/8c/Aliz&PLA&8色红-黄-蓝-品红-青-白-绿-黑&20260213.npy",
      "8-Color Max",
      "2738",
    ],
    [
      "../../../../tests/fixtures/lut_regression/Aliz/PETG/5色/Aliz&PETG&5color&红-黄-蓝-白-黑-20260304.npy",
      "5-Color Extended",
      "2468",
    ],
  ])(
    "lists a supported 5/6/8-color LUT without the unsupported warning",
    async (relative, mode, count) => {
      render(<LocalLutLibrary />);
      await waitFor(() => expect(useLocalLutLibraryStore.getState().loaded).toBe(true));
      await openLibrary();
      await upload(fileFrom(fixture(relative)));

      expect(await screen.findByTestId("local-lut-item")).toBeInTheDocument();
      expect(screen.getByText(mode)).toBeInTheDocument();
      expect(screen.getByText(count)).toBeInTheDocument();
      expect(
        screen.queryByText(zh("local_lut_unsupported_generation")),
      ).toBeNull();
    },
  );

  it("shows a clear error for corrupt JSON and does not add an entry", async () => {
    render(<LocalLutLibrary />);
    await waitFor(() => expect(useLocalLutLibraryStore.getState().loaded).toBe(true));
    await openLibrary();

    await upload(new File([new TextEncoder().encode("{not json")], "broken.json"));

    expect(await screen.findByTestId("local-lut-error")).toHaveTextContent(
      zh("local_lut_error_invalid_json"),
    );
    expect(screen.queryByTestId("local-lut-item")).toBeNull();
    expect(await listLocalLuts()).toEqual([]);
  });

  it("shows a clear error for unsupported files", async () => {
    render(<LocalLutLibrary />);
    await waitFor(() => expect(useLocalLutLibraryStore.getState().loaded).toBe(true));
    await openLibrary();

    await upload(new File([new Uint8Array([1, 2, 3])], "broken.txt"));

    expect(await screen.findByTestId("local-lut-error")).toHaveTextContent(
      zh("local_lut_error_unsupported_format"),
    );
  });

  it("shows the local-only foundation note", async () => {
    render(<LocalLutLibrary />);
    await waitFor(() => expect(useLocalLutLibraryStore.getState().loaded).toBe(true));
    await openLibrary();

    expect(screen.getByText(zh("local_lut_intro"))).toBeInTheDocument();
    expect(screen.getByText(zh("local_lut_accepts"))).toBeInTheDocument();
    expect(screen.getByText(zh("local_lut_storage_note"))).toBeInTheDocument();
  });

  it("selects an imported LUT into converter state as a legacy source", async () => {
    const input = fixture(
      "../../../../tests/fixtures/frozen_assets/luts/4c/Aliz&PLA&4色CMYW&20260223.npy",
    );
    render(<LocalLutLibrary />);
    await waitFor(() => expect(useLocalLutLibraryStore.getState().loaded).toBe(true));
    await openLibrary();
    await upload(fileFrom(input));
    await screen.findByTestId("local-lut-item");

    fireEvent.click(
      screen.getByRole("button", { name: zh("local_lut_use") }),
    );

    const state = useConverterStore.getState();
    expect(state.source_version).toBe("legacy");
    expect(state.localLutId).toBe(
      useLocalLutLibraryStore.getState().items[0]?.id,
    );
    expect(state.lut_name).toBe("Aliz&PLA&4色CMYW&20260223");
    expect(state.color_mode).toBe("4-Color (CMYW)");
    expect(screen.getByRole("button", { name: zh("local_lut_selected") }))
      .toBeInTheDocument();
  });
});
