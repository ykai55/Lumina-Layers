/** LOCAL_ONLY mounts the upstream converter shell, not a parallel layout. */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";

vi.mock("../wasmLocal/localMode", () => ({ LOCAL_ONLY: true }));
vi.mock("../api/client", () => ({
  default: {
    get: vi.fn().mockRejectedValue(new Error("unused in local mode")),
    post: vi.fn().mockRejectedValue(new Error("unused in local mode")),
  },
  apiErrorToVisibleMessage: vi.fn((_error: unknown, fallback: string) => fallback),
}));
vi.mock("../components/Scene3D", () => ({
  default: ({ browserLocal }: { browserLocal?: boolean }) => (
    <div data-testid="scene3d-mock" data-browser-local={String(Boolean(browserLocal))} />
  ),
}));
vi.mock("../components/widget/WidgetWorkspace", () => ({
  WidgetWorkspace: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../components/projects/ProjectWorkspace", () => ({
  default: ({ children }: { children?: ReactNode }) => <div data-testid="project-workspace-mock">{children}</div>,
}));
vi.mock("../hooks/useAutoPreview", () => ({ useAutoPreview: vi.fn() }));
vi.mock("../hooks/usePuzzleLayoutPreview", () => ({ usePuzzleLayoutPreview: vi.fn() }));
vi.mock("../hooks/useSessionLease", () => ({ useSessionLease: vi.fn() }));
vi.mock("../hooks/useAnnouncement", () => ({
  useAnnouncement: () => ({
    visible: false,
    entries: [],
    entry: null,
    version: "",
    close: vi.fn(),
    dismissThisVersion: vi.fn(),
  }),
}));

import App from "../App";
import { useWidgetStore } from "../stores/widgetStore";

beforeEach(() => {
  useWidgetStore.setState({ activeTab: "converter", activeConverterSubTab: "core" });
  localStorage.clear();
});

describe("browser-local App shell", () => {
  it("renders the shared primary and secondary navigation with the shared 3D center", async () => {
    render(<App />);

    await screen.findByTestId("tab-converter");
    expect(screen.getByTestId("tab-lut-management")).toBeInTheDocument();
    expect(screen.getByTestId("tab-material-management")).toBeInTheDocument();
    expect(screen.queryByTestId("tab-workshop")).not.toBeInTheDocument();
    expect(screen.queryByTestId("tab-settings")).not.toBeInTheDocument();

    expect(screen.getByTestId("subtab-converter-core")).toBeInTheDocument();
    expect(screen.getByTestId("subtab-converter-color")).toBeInTheDocument();
    expect(screen.getByTestId("subtab-converter-advanced")).toBeInTheDocument();

    expect(screen.queryByTestId("local-lut-nav")).not.toBeInTheDocument();
    expect(screen.queryByTestId("local-preview-panel")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("scene3d-mock")).toHaveAttribute("data-browser-local", "true"));
  });
});
