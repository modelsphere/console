import { DetailHeader } from "./detail-header";
import { EmptyState, type EmptyStateProps } from "./empty-state";
import { LoadingBlock } from "./loading-block";
import { PanelTabs, type PanelTabsItem } from "./panel-tabs";
import { Tabs, TabsContent } from "./ui/tabs";

export interface DetailLoadStateProps {
  title: string;
  backLabel: string;
  onBack: () => void;
  tabs: PanelTabsItem[];
  tab: string;
  onTabChange: (value: string) => void;
  message?: string;
  situation?: EmptyStateProps["situation"];
  onRetry?: () => void;
}

export function DetailLoadState({ title, backLabel, onBack, tabs, tab, onTabChange, message, situation, onRetry }: DetailLoadStateProps) {
  return (
    <div className="h-full overflow-auto bg-surface-page">
      <Tabs value={tab} onValueChange={(value) => onTabChange(value)} className="min-h-full flex-col gap-4 p-4">
        <DetailHeader title={title} backLabel={backLabel} onBack={onBack} />
        <PanelTabs items={tabs} />
        <TabsContent value={tab} className="flex flex-1 flex-col p-0">
          {situation
            ? <EmptyState situation={situation} description={message} onRetry={onRetry} className="flex-1" />
            : <LoadingBlock className="flex-1" />}
        </TabsContent>
      </Tabs>
    </div>
  );
}
