
import * as vscode from 'vscode';
import { PersonalityManager, Personality } from '../personalityManager';
import { PersonalityItem } from './treeItems';

/**
 * Lightweight collapsible group node used to cluster personalities by category.
 * Children are resolved on-demand by the tree provider (never persisted here).
 */
class CategoryItem extends vscode.TreeItem {
    constructor(public readonly categoryName: string, childCount: number) {
        super(categoryName, vscode.TreeItemCollapsibleState.Expanded);
        this.contextValue = 'personalityCategory';
        this.description = `${childCount} item${childCount > 1 ? 's' : ''}`;
        this.iconPath = new vscode.ThemeIcon('folder');
        this.id = `category:${categoryName}`;
    }
}

const UNCATEGORIZED = 'General';

export class PersonalitiesTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
    private _onDidChangeTreeData: vscode.EventEmitter<vscode.TreeItem | undefined | null | void> = new vscode.EventEmitter<vscode.TreeItem | undefined | null | void>();
    readonly onDidChangeTreeData: vscode.Event<vscode.TreeItem | undefined | null | void> = this._onDidChangeTreeData.event;

    constructor(private personalityManager: PersonalityManager) {
        this.personalityManager.onDidChange(() => this.refresh());
    }

    refresh(): void {
        this._onDidChangeTreeData.fire();
    }

    getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
        return element;
    }

    /** Groups personalities by their `category`, uncategorized falling into "General". */
    private groupByCategory(personalities: Personality[]): Map<string, Personality[]> {
        const groups = new Map<string, Personality[]>();
        for (const p of personalities) {
            const name = (p.category && p.category.trim()) || UNCATEGORIZED;
            const bucket = groups.get(name);
            if (bucket) {
                bucket.push(p);
            } else {
                groups.set(name, [p]);
            }
        }
        return groups;
    }

    async getChildren(element?: vscode.TreeItem): Promise<vscode.TreeItem[]> {
        if (!element) {
            const groups = this.groupByCategory(this.personalityManager.getPersonalities());
            // Real categories sort alphabetically; the uncategorized bucket is always last.
            const names = Array.from(groups.keys()).sort((a, b) => {
                if (a === UNCATEGORIZED) return 1;
                if (b === UNCATEGORIZED) return -1;
                return a.localeCompare(b);
            });
            return names.map(name => new CategoryItem(name, groups.get(name)!.length));
        }

        if (element instanceof CategoryItem) {
            const bucket = this.groupByCategory(this.personalityManager.getPersonalities()).get(element.categoryName) ?? [];
            return bucket.map(p => this.buildPersonalityItem(p));
        }

        return [];
    }

    private buildPersonalityItem(p: Personality): PersonalityItem {
        const item = new PersonalityItem(p);
        if (p.icon && p.icon.startsWith('data:image/')) {
            try {
                item.iconPath = vscode.Uri.parse(p.icon);
            } catch {}
        }
        const toolsCount = (p.tools?.length || 0) + (p.extraTools?.length || 0);
        const skillsCount = (p.skills?.length || 0) + (p.extraSkills?.length || 0);
        const extras: string[] = [];
        if (toolsCount > 0) extras.push(`${toolsCount} tool${toolsCount > 1 ? 's' : ''}`);
        if (skillsCount > 0) extras.push(`${skillsCount} skill${skillsCount > 1 ? 's' : ''}`);
        if (extras.length > 0) {
            item.description = extras.join(' · ');
        }
        return item;
    }
}
