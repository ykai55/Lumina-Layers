import { useI18n } from "../i18n/context";
import { useWidgetStore } from "../stores/widgetStore";
import type { TabId } from "../types/widget";

const LOCAL_TABS: Array<{ id: TabId; labelKey: string }> = [
  { id: "converter", labelKey: "tab.converter" },
  { id: "vectorizer", labelKey: "tab.vectorizer" },
  { id: "calibration", labelKey: "tab.calibration" },
  { id: "extractor", labelKey: "tab.extractor" },
  { id: "material-library", labelKey: "tab.materialLibrary" },
  { id: "gradient-card-generate", labelKey: "tab.gradientCardGenerate" },
  { id: "gradient-card-extract", labelKey: "tab.gradientCardExtract" },
  { id: "material-recipe", labelKey: "tab.materialRecipe" },
  { id: "material-gamut", labelKey: "tab.materialGamut" },
  { id: "material-cache", labelKey: "tab.materialCache" },
  { id: "lut-manager", labelKey: "tab.lutManager" },
  { id: "lut-details", labelKey: "tab.lutDetails" },
  { id: "lut-compare", labelKey: "tab.lutCompare" },
  { id: "five-color", labelKey: "tab.fiveColor" },
];

/** Browser-local navigation for the converter and the local LUT tools. */
export default function LocalLutNav() {
  const { t } = useI18n();
  const activeTab = useWidgetStore((state) => state.activeTab);
  const setActiveTab = useWidgetStore((state) => state.setActiveTab);

  return (
    <nav
      data-testid="local-lut-nav"
      className="flex shrink-0 items-center gap-1 overflow-x-auto border-b panel-divider bg-slate-100/90 px-3 py-1.5 dark:bg-slate-900/70"
    >
      {LOCAL_TABS.map((tab) => {
        const active = activeTab === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            aria-pressed={active}
            onClick={() => setActiveTab(tab.id)}
            className={`min-h-8 shrink-0 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
              active
                ? "bg-blue-500 text-white"
                : "text-slate-600 hover:bg-slate-200 dark:text-slate-300 dark:hover:bg-slate-800"
            }`}
          >
            {t(tab.labelKey)}
          </button>
        );
      })}
    </nav>
  );
}
