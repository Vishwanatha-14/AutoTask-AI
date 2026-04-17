import { GoogleGenAI, Type } from "@google/genai";
import { Workflow, TaskLog } from "../types";

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

export async function analyzeActivity(logs: TaskLog[]): Promise<string> {
  const prompt = `
    Analyze the following user activity logs and suggest new repetitive tasks that could be automated.
    Provide actionable insights to boost productivity.
    
    Logs:
    ${JSON.stringify(logs)}
  `;

  try {
    const response = await ai.models.generateContent({
      model: "gemini-3-flash-preview",
      contents: prompt,
      config: {
        systemInstruction: "You are an expert productivity analyst. Provide concise, high-impact suggestions."
      }
    });

    return response.text || "No insights available at this time.";
  } catch (error) {
    console.error("AI Analysis failed:", error);
    return "Failed to generate AI insights.";
  }
}

export async function planAutomations(workflows: Workflow[]): Promise<any> {
  try {
    const response = await ai.models.generateContent({
      model: "gemini-3-flash-preview",
      contents: `Plan an optimized schedule for the following automation workflows to avoid overlaps and maximize efficiency: ${JSON.stringify(workflows)}`,
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            plannedSchedules: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  workflowId: { type: Type.STRING },
                  suggestedTime: { type: Type.STRING, description: "ISO 8601 time format" },
                  reasoning: { type: Type.STRING }
                }
              }
            }
          }
        }
      }
    });

    return JSON.parse(response.text.trim());
  } catch (error) {
    console.error("AI Planning failed:", error);
    return { plannedSchedules: [] };
  }
}

export async function generateWeeklyReport(stats: any): Promise<string> {
  const prompt = `
    Generate a professional weekly automation report based on these stats:
    ${JSON.stringify(stats)}
    
    Include:
    - Summary of hours saved
    - Success rate analysis
    - Suggestions for next week
  `;

  try {
    const response = await ai.models.generateContent({
      model: "gemini-3-flash-preview",
      contents: prompt,
      config: {
        systemInstruction: "You are a professional report generator. Use a sophisticated, technical tone."
      }
    });

    return response.text || "Report generation failed.";
  } catch (error) {
    console.error("Report generation failed:", error);
    return "Error generating report.";
  }
}
