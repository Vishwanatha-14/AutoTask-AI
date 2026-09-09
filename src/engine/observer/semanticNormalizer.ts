/**
 * AutoTask AI - Semantic Normalizer & Context Extractor
 * 
 * Transforms raw Windows desktop window observations into clean, structured SemanticEvents.
 * Maps window titles and active applications into workflow-level semantic interactions.
 */

import { NativeWindowInfo, NativeUIContext } from './types';
import { SemanticEvent } from '../../types';

export class SemanticNormalizer {
  /**
   * Normalizes a native window transition into a SemanticEvent
   */
  public static normalizeWindowTransition(
    windowInfo: NativeWindowInfo,
    previousWindow?: NativeWindowInfo | null
  ): SemanticEvent {
    const appName = windowInfo.process_name || 'unknown.exe';
    const winTitle = windowInfo.window_title || '';
    const cleanTitle = winTitle.trim();

    // Determine semantic action based on application & title pattern
    let actionType = 'window_focus';
    let elementType = 'application_window';
    let elementName = cleanTitle || appName;

    const lowerApp = appName.toLowerCase();
    const lowerTitle = cleanTitle.toLowerCase();

    if (lowerApp.includes('excel') || lowerTitle.endsWith('.xlsx') || lowerTitle.endsWith('.csv')) {
      elementType = 'spreadsheet_workbook';
      elementName = cleanTitle.replace(/ - (Microsoft Excel|Excel)$/i, '');
      actionType = 'focus_spreadsheet';
    } else if (lowerApp.includes('chrome') || lowerApp.includes('msedge') || lowerApp.includes('firefox')) {
      elementType = 'browser_tab';
      elementName = cleanTitle;
      actionType = 'navigate_page';
    } else if (lowerApp.includes('outlook') || lowerTitle.includes('mail') || lowerTitle.includes('inbox')) {
      elementType = 'mail_client';
      elementName = cleanTitle;
      actionType = 'read_inbox';
    } else if (lowerApp.includes('slack') || lowerApp.includes('teams') || lowerApp.includes('discord')) {
      elementType = 'communication_channel';
      elementName = cleanTitle;
      actionType = 'focus_channel';
    } else if (lowerApp.includes('code') || lowerApp.includes('devenv') || lowerApp.includes('notepad')) {
      elementType = 'editor_buffer';
      elementName = cleanTitle;
      actionType = 'edit_file';
    }

    const context: Record<string, any> = {
      process_id: windowInfo.process_id,
      hwnd: windowInfo.hwnd,
      class_name: windowInfo.class_name,
      previous_application: previousWindow?.process_name || null,
      previous_window_title: previousWindow?.window_title || null,
      transition_timestamp: windowInfo.timestamp,
    };

    const eventId = `evt-${Date.now()}-${Math.floor(Math.random() * 1000)}`;

    return {
      id: eventId,
      event_id: eventId,
      timestamp: windowInfo.timestamp || new Date().toISOString(),
      application: appName,
      window_title: cleanTitle,
      action_type: actionType,
      element_name: elementName,
      element_type: elementType,
      context,
      sensitivity: 'normal',
    };
  }

  /**
   * Normalizes a direct UI interaction context
   */
  public static normalizeInteraction(
    context: NativeUIContext,
    action: string,
    elementName: string,
    extraContext: Record<string, any> = {}
  ): SemanticEvent {
    const eventId = `evt-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    return {
      id: eventId,
      event_id: eventId,
      timestamp: new Date().toISOString(),
      application: context.active_application || 'unknown.exe',
      window_title: context.active_window_title || '',
      action_type: action,
      element_name: elementName,
      element_type: context.element_type || 'ui_element',
      context: {
        process_id: context.process_id,
        ...extraContext,
      },
      sensitivity: 'normal',
    };
  }
}
