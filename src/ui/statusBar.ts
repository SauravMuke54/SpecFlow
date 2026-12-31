import * as vscode from 'vscode';
import type { SpecFlowService } from '../orchestrator/service';

export class StatusBar implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);

  constructor(private readonly service: SpecFlowService) {
    this.item.command = 'specflow.refresh';
    this.service.onDidChange(() => void this.update());
    void this.update();
  }

  private async update(): Promise<void> {
    const features = await this.service.registry.listFeatures();
    const active = features.filter((feature) => feature.status === 'active');
    const running = active.filter((feature) =>
      Object.values(feature.stages).some((stage) => stage.status === 'running'),
    );
    this.item.text = `$(rocket) SpecFlow: ${active.length} active${running.length ? ` · ${running.length} running` : ''}`;
    this.item.show();
  }

  dispose(): void {
    this.item.dispose();
  }
}
