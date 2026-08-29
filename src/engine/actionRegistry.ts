/**
 * AutoTask AI - Action Registry & Action Metadata
 */

export interface ActionDefinition {
  name: string;
  category: 'system' | 'browser' | 'office' | 'file' | 'ai' | 'network';
  description: string;
  isRetryableByDefault: boolean;
  defaultTimeoutSec: number;
}

export class ActionRegistry {
  private static actions: Map<string, ActionDefinition> = new Map();

  static {
    ActionRegistry.register({
      name: 'open_application',
      category: 'system',
      description: 'Launch or focus a desktop application window',
      isRetryableByDefault: true,
      defaultTimeoutSec: 15,
    });

    ActionRegistry.register({
      name: 'click_button',
      category: 'browser',
      description: 'Click a UI button or element',
      isRetryableByDefault: true,
      defaultTimeoutSec: 10,
    });

    ActionRegistry.register({
      name: 'fill_input',
      category: 'browser',
      description: 'Enter text into an input field',
      isRetryableByDefault: true,
      defaultTimeoutSec: 10,
    });

    ActionRegistry.register({
      name: 'edit_cell',
      category: 'office',
      description: 'Write value or formula to a spreadsheet cell',
      isRetryableByDefault: true,
      defaultTimeoutSec: 10,
    });

    ActionRegistry.register({
      name: 'read_cell',
      category: 'office',
      description: 'Read value or formula from a spreadsheet cell',
      isRetryableByDefault: true,
      defaultTimeoutSec: 10,
    });

    ActionRegistry.register({
      name: 'download_file',
      category: 'file',
      description: 'Download file from URL or mailbox',
      isRetryableByDefault: true,
      defaultTimeoutSec: 30,
    });

    ActionRegistry.register({
      name: 'file_upload',
      category: 'file',
      description: 'Upload file to web portal or application',
      isRetryableByDefault: true,
      defaultTimeoutSec: 30,
    });

    ActionRegistry.register({
      name: 'scan_inbox_attachments',
      category: 'office',
      description: 'Scan Outlook inbox attachments matching pattern',
      isRetryableByDefault: true,
      defaultTimeoutSec: 20,
    });

    ActionRegistry.register({
      name: 'extract_table_data',
      category: 'ai',
      description: 'Extract structured table records from document',
      isRetryableByDefault: true,
      defaultTimeoutSec: 45,
    });

    ActionRegistry.register({
      name: 'append_spreadsheet_row',
      category: 'office',
      description: 'Append row of records into spreadsheet sheet',
      isRetryableByDefault: false, // Non-idempotent: avoid duplicate rows on uncontrolled retry
      defaultTimeoutSec: 15,
    });

    ActionRegistry.register({
      name: 'post_slack_webhook',
      category: 'network',
      description: 'Post structured message to Slack channel',
      isRetryableByDefault: false, // Non-idempotent: avoid spamming channel
      defaultTimeoutSec: 15,
    });

    ActionRegistry.register({
      name: 'delete_file',
      category: 'file',
      description: 'Permanently remove file from filesystem',
      isRetryableByDefault: false, // Non-idempotent / destructive
      defaultTimeoutSec: 10,
    });

    ActionRegistry.register({
      name: 'execute_batch_action',
      category: 'system',
      description: 'Execute batch UI task sequences',
      isRetryableByDefault: true,
      defaultTimeoutSec: 25,
    });
  }

  public static register(def: ActionDefinition): void {
    ActionRegistry.actions.set(def.name, def);
  }

  public static get(name: string): ActionDefinition | undefined {
    return ActionRegistry.actions.get(name);
  }

  public static has(name: string): boolean {
    return ActionRegistry.actions.has(name);
  }

  public static isActionRetryable(actionName: string): boolean {
    const def = ActionRegistry.get(actionName);
    if (!def) return true; // default lenient
    return def.isRetryableByDefault;
  }

  public static getDefaultTimeout(actionName: string): number {
    const def = ActionRegistry.get(actionName);
    return def ? def.defaultTimeoutSec : 15;
  }
}
