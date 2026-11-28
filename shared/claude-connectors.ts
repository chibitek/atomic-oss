// Apps a person can connect through their own Claude account. Anthropic's
// connector directory carries official connectors run by these vendors
// (checked 2026-10-02). Some of them, QuickBooks among them, only accept
// clients the vendor has approved, so Atomic cannot add them as MCP servers
// of its own; a bot on the Claude engine can still use them once the person
// turns the connector on at claude.ai and switches on "Also use my Claude
// Code MCP servers" (features.claudeUserMcp, Settings > Marketplace > MCP
// servers). Only vendor-run connectors belong here; never a third party's.

export const CLAUDE_CONNECTORS_URL = "https://claude.ai/settings/connectors";

export interface ClaudeAccountConnector {
  id: string;
  /** The name the vendor uses. English only, like brand names. */
  name: string;
  /** One friendly line, shown under the name. */
  description: string;
  /** Other words a person might use for it. Lowercase. */
  aliases: readonly string[];
}

export const CLAUDE_ACCOUNT_CONNECTORS: readonly ClaudeAccountConnector[] = Object.freeze([
  { id: "quickbooks", name: "Intuit QuickBooks", description: "Reports, invoices, customers and payroll from QuickBooks Online.", aliases: ["quickbooks", "quickbooks online", "qbo", "qb", "intuit"] },
  { id: "mailchimp", name: "Intuit Mailchimp", description: "Plan and edit Mailchimp email campaigns.", aliases: ["mailchimp"] },
  { id: "xero", name: "Xero", description: "Profit and loss, cash and aged receivables from Xero.", aliases: ["xero"] },
  { id: "gmail", name: "Gmail", description: "Search, read and draft email in Gmail.", aliases: ["gmail", "google mail", "google workspace", "g suite"] },
  { id: "google-calendar", name: "Google Calendar", description: "See and manage events in Google Calendar.", aliases: ["google calendar", "gcal", "google workspace"] },
  { id: "google-drive", name: "Google Drive", description: "Search and read files in Google Drive.", aliases: ["google drive", "gdrive", "google docs", "google sheets", "google workspace"] },
  { id: "microsoft-365", name: "Microsoft 365", description: "Outlook mail and calendar, Teams, SharePoint and OneDrive.", aliases: ["microsoft 365", "office 365", "m365", "o365", "outlook", "teams", "microsoft teams", "sharepoint", "onedrive"] },
  { id: "slack", name: "Slack", description: "Search and send messages in Slack.", aliases: ["slack"] },
  { id: "zoom", name: "Zoom", description: "Search and recap Zoom meetings and recordings.", aliases: ["zoom"] },
  { id: "dropbox", name: "Dropbox", description: "Search and organize files in Dropbox.", aliases: ["dropbox"] },
  { id: "box", name: "Box", description: "Search and read content in Box.", aliases: ["box", "box.com"] },
  { id: "docusign", name: "Docusign", description: "Agreements and signing workflows in Docusign.", aliases: ["docusign", "docu sign"] },
  { id: "salesforce", name: "Salesforce", description: "Accounts, opportunities and records in Salesforce.", aliases: ["salesforce", "sfdc"] },
  { id: "shopify", name: "Shopify", description: "Products, orders and customers in your Shopify store.", aliases: ["shopify"] },
]);

export function claudeAccountConnector(id: string): ClaudeAccountConnector | undefined {
  return CLAUDE_ACCOUNT_CONNECTORS.find((connector) => connector.id === id);
}
