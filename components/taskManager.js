// FILE: components/taskManager.js
// Phase 3b: Advanced Interactions - Drag-and-Drop Reordering & Item Linking
// Phase 4: Permissions & Security - UI Guarding for read-only views
// Phase 5: Real-time updates integration
// Provides task management interface for a selected project

import { TASK_WORDS } from '../utils/statusWords.js';
import { workDone } from '../utils/workDone.js';
import { state, setState } from '../state.js';
import { loadProjectTasks } from '../utils/projectTasks.js';
import { log } from '../utils/debug.js';
import * as api from '../api.js';
import { showToast } from '../ui.js';
import { triggerSave } from '../events.js';
import { showDetailModal } from './modal.js';
import { setRecordCatalogMembership, suggestRecordForCatalog } from './publicCatalog.js';
import { fillPlanChoices } from '../utils/recentPlans.js';
import { planHtml, planText } from '../utils/planWording.js';
import { PRIORITY_ORDER, taskPriority } from '../utils/taskPriority.js';
import { dueOf, timeWords } from '../utils/dueTime.mjs';
import { getTaskCatalogItem } from '../utils/wtfPlatform.js';
import { mountTaskDiscussion } from './taskDiscussion.js';
import { getCurrentUser } from '../chat.js';
import { formatMessageContent } from './unifiedChatPanel.js';
import { addPlanMessage, getPlanMessages, getTaskThreadRoots, setPlanMessageReactions } from '../utils/openConversations.js';
import { isPlanReadOnly } from '../utils/planAccess.js';
import { guestSharingButton } from './collab/guestSharing.js';
import { collabSupHTML, openCollabReactions } from './collab/collabControl.js';
import { mountTaskCollaboratorPicker } from './taskCollaboratorPicker.js';
import { getTaskCollaboratorLabels, loadTaskCollaborators, saveTaskCollaborators } from '../utils/taskCollaborators.js';
import {
    initializeRealtimeUpdates,
    cleanupRealtimeUpdates,
    registerTaskManagerCallback,
    broadcastTaskCreated,
    broadcastTaskUpdated,
    broadcastTaskDeleted,
    broadcastTaskMoved,
    broadcastTaskReordered
} from '../utils/realtimeUpdates.js';

// Local component state
let currentProjectId = null;
let currentTasks = [];
let editingTaskId = null;
let sortableInstances = []; // Track SortableJS instances for cleanup
let disposeTaskDiscussion = null;
let disposeCollaboratorPicker = null;
let sourceMessageId = null; // Track the message ID that triggered task creation from chat

/**
 * Initialize the Task Manager for a specific project
 * Main entry point for the component
 * @param {string} containerId - The DOM element ID to mount the task UI
 * @param {string} projectId - The project/session ID to manage tasks for
 */
export async function initTaskManager(containerId, projectId) {
    // DEBUG: Always log task manager initialization to console for debugging
    console.log('[TaskManager DEBUG] initTaskManager called with:', { containerId, projectId });
    log('TaskManager', `Initializing task manager for project: ${projectId}`);

    const container = document.getElementById(containerId);
    if (!container) {
        console.error(`[TaskManager DEBUG] Container with ID "${containerId}" not found`);
        console.error(`TaskManager: Container with ID "${containerId}" not found`);
        return;
    }
    console.log('[TaskManager DEBUG] Container found:', container);

    if (!projectId) {
        console.error('[TaskManager DEBUG] projectId is missing or falsy:', projectId);
        console.error('TaskManager: projectId is required');
        renderEmptyState(container, 'No project selected');
        return;
    }

    currentProjectId = projectId;

    // Show loading state
    console.log('[TaskManager DEBUG] Rendering loading state...');
    renderLoadingState(container);

    try {
        // Fetch tasks for this project
        console.log('[TaskManager DEBUG] Starting api.fetchTasks() call...');
        const fetchStartTime = performance.now();
        const [tasks] = await Promise.all([loadProjectTasks(projectId, api.fetchTasks, { force: true }), loadTaskCollaborators(projectId).catch(() => null)]);
        const fetchEndTime = performance.now();
        console.log(`[TaskManager DEBUG] api.fetchTasks() completed in ${(fetchEndTime - fetchStartTime).toFixed(2)}ms`);
        console.log('[TaskManager DEBUG] Tasks fetched:', { count: tasks?.length ?? 'null/undefined', tasks });

        // Ensure tasks is an array (defensive programming)
        const taskArray = Array.isArray(tasks) ? tasks : [];
        console.log('[TaskManager DEBUG] Task array after validation:', { count: taskArray.length });

        // Update local and global state
        currentTasks = taskArray;
        updateTasksState(projectId, taskArray);
        console.log('[TaskManager DEBUG] State updated with tasks');

        // Render the task UI
        console.log('[TaskManager DEBUG] Calling renderTaskManager...');
        console.log('[TaskManager DEBUG] Container BEFORE render:', {
            innerHTML: container.innerHTML.substring(0, 200),
            hasLoadingSpinner: container.innerHTML.includes('task-loading-spinner'),
            childElementCount: container.childElementCount
        });

        renderTaskManager(container, taskArray);

        console.log('[TaskManager DEBUG] renderTaskManager completed');
        console.log('[TaskManager DEBUG] Container AFTER render:', {
            innerHTML: container.innerHTML.substring(0, 200),
            hasTaskManager: container.innerHTML.includes('task-manager'),
            hasLoadingSpinner: container.innerHTML.includes('task-loading-spinner'),
            hasTaskListEmpty: container.innerHTML.includes('task-list-empty'),
            childElementCount: container.childElementCount
        });

        // Verify expected elements are in DOM
        const taskManagerEl = container.querySelector('.task-manager');
        const addBtn = container.querySelector('#task-add-btn');
        const taskListContainer = container.querySelector('#task-list-container');
        console.log('[TaskManager DEBUG] DOM verification:', {
            taskManagerFound: !!taskManagerEl,
            addButtonFound: !!addBtn,
            taskListContainerFound: !!taskListContainer,
            containerDisplay: window.getComputedStyle(container).display,
            containerVisibility: window.getComputedStyle(container).visibility,
            containerOpacity: window.getComputedStyle(container).opacity
        });

        // Add MutationObserver to track if anything changes the container
        const observer = new MutationObserver((mutations) => {
            mutations.forEach((mutation) => {
                console.warn('[TaskManager DEBUG] MUTATION DETECTED after render!', {
                    type: mutation.type,
                    target: mutation.target.className || mutation.target.id,
                    addedNodes: mutation.addedNodes.length,
                    removedNodes: mutation.removedNodes.length
                });
                if (mutation.type === 'childList') {
                    console.warn('[TaskManager DEBUG] Container innerHTML after mutation:', container.innerHTML.substring(0, 200));
                }
            });
        });
        observer.observe(container, { childList: true, subtree: true, characterData: true });
        // Auto-disconnect after 5 seconds to avoid memory issues
        setTimeout(() => {
            observer.disconnect();
            console.log('[TaskManager DEBUG] MutationObserver disconnected after 5s');
        }, 5000);

        // Phase 5: Initialize real-time updates for this project
        console.log('[TaskManager DEBUG] Initializing real-time updates...');
        initializeRealtimeUpdates(projectId, {
            onTaskUpdate: handleRealtimeTaskUpdate
        });

        // Register callback for real-time updates
        registerTaskManagerCallback(handleRealtimeTaskUpdate);

        console.log(`[TaskManager DEBUG] Task manager fully initialized with ${taskArray.length} tasks`);
        log('TaskManager', `Loaded ${taskArray.length} tasks for project ${projectId}`);
    } catch (error) {
        console.error('[TaskManager DEBUG] Error in initTaskManager:', error);
        console.error('[TaskManager DEBUG] Error stack:', error?.stack);
        console.error('TaskManager: Error initializing:', error);
        renderErrorState(container, 'Failed to load tasks. Check console for details.');
    }
}

/**
 * Update the global state with task data
 * @param {string} projectId - The project ID
 * @param {Array} tasks - Array of task records
 */
function updateTasksState(projectId, tasks) {
    // Update tasks.all map
    tasks.forEach(task => {
        state.tasks.all.set(task.id, task);
    });

    // Update tasks.byProject map
    state.tasks.byProject.set(projectId, tasks);

    // Notify listeners (e.g. UCP badges) that tasks are now available
    window.dispatchEvent(new CustomEvent('tasks-state-updated'));
}

/**
 * Render loading state
 * @param {HTMLElement} container - The container element
 */
function renderLoadingState(container) {
    container.innerHTML = `
        <div class="task-manager-loading">
            <div class="task-loading-spinner"></div>
            <p>Loading tasks...</p>
        </div>
    `;
}

/**
 * Render error state
 * @param {HTMLElement} container - The container element
 * @param {string} message - Error message to display
 */
function renderErrorState(container, message) {
    container.innerHTML = `
        <div class="task-manager-error">
            <p>${message}</p>
            <button class="task-retry-btn" onclick="window.taskManager?.retry()">Retry</button>
        </div>
    `;
}

/**
 * Render empty state when no project is selected
 * @param {HTMLElement} container - The container element
 * @param {string} message - Message to display
 */
function renderEmptyState(container, message) {
    container.innerHTML = `
        <div class="task-manager-empty">
            <p>${message}</p>
        </div>
    `;
}

/**
 * Render the main task manager UI
 * @param {HTMLElement} container - The container element
 * @param {Array} tasks - Array of task records
 */
function renderTaskManager(container, tasks) {
    console.log('[TaskManager DEBUG] renderTaskManager called with', { tasksCount: tasks?.length ?? 'null/undefined' });
    console.log('[TaskManager DEBUG] renderTaskManager container reference:', {
        id: container?.id,
        tagName: container?.tagName,
        exists: !!container
    });

    // Cleanup existing Sortable instances before re-rendering
    cleanupSortables();

    // Phase 4: Check user permissions - default to read-only while loading
    const currentRole = state.permissions?.currentRole;
    const isLoading = state.permissions?.isLoading !== false;
    const canEditByRole = api.canEdit(currentRole);
    // Fallback: If permissions weren't loaded (direct URL access), use session.isOwned
    const canEditByOwnership = state.session.isOwned === true;
    const canUserEdit = (!isLoading && canEditByRole) || canEditByOwnership;
    const isUserViewer = !isLoading && api.isViewer(currentRole) && !canEditByOwnership;

    console.log('[TaskManager DEBUG] Permission state:', { currentRole, isLoading, canEditByRole, canEditByOwnership, canUserEdit, isUserViewer });

    // Add a class to the container for permission-based styling
    const permissionClass = isLoading ? 'permissions-loading' : (canUserEdit ? 'can-edit' : 'read-only');

    // Build the HTML string first for debugging
    const taskListHtml = renderTaskList(tasks);
    console.log('[TaskManager DEBUG] taskListHtml preview:', taskListHtml.substring(0, 150));

    const fullHtml = `
        <div class="task-manager ${permissionClass}">
            <div class="task-manager-header">
                <h3>Tasks</h3>
                <div class="task-manager-header-actions">
                    ${canUserEdit ? '<button class="task-add-btn" id="task-add-btn">+ New Task</button>' : ''}
                    ${canUserEdit ? '<button class="task-archive-completed-btn" id="task-archive-completed-btn" title="Archive completed tasks">🗑 Clear Done</button>' : ''}
                    ${isUserViewer ? '<span class="task-viewer-badge">View Only</span>' : ''}
                </div>
            </div>
            <div id="task-list-container" class="task-list-container">
                ${taskListHtml}
            </div>
        </div>
    `;

    console.log('[TaskManager DEBUG] About to set innerHTML, fullHtml preview:', fullHtml.substring(0, 200));
    console.log('[TaskManager DEBUG] container.innerHTML BEFORE:', container.innerHTML.substring(0, 100));

    container.innerHTML = fullHtml;

    console.log('[TaskManager DEBUG] container.innerHTML AFTER:', container.innerHTML.substring(0, 200));
    console.log('[TaskManager DEBUG] Container innerHTML set, attaching event listeners...');

    // Attach event listeners
    attachEventListeners(container);

    // Initialize drag-and-drop only if user can edit
    if (canUserEdit) {
        initializeSortable();
    }

    console.log('[TaskManager DEBUG] renderTaskManager completed successfully');
}

/**
 * Render the task list grouped by status
 * @param {Array} tasks - Array of task records
 * @returns {string} - HTML string for the task list
 */
function renderTaskList(tasks) {
    if (!tasks || tasks.length === 0) {
        return `
            <div class="task-list-empty">
                <p>No tasks yet. Click "+ New Task" to create one.</p>
            </div>
        `;
    }

    // Sort tasks by Order field if available, otherwise by creation time
    const sortedTasks = [...tasks].sort((a, b) => {
        const orderA = a.fields.Order ?? Infinity;
        const orderB = b.fields.Order ?? Infinity;
        if (orderA !== orderB) return orderA - orderB;
        return new Date(a.createdTime) - new Date(b.createdTime);
    });

    // Group tasks by status for Kanban-style display
    const statusGroups = {
        [api.TASK_STATUS.PENDING]: [],
        [api.TASK_STATUS.IN_PROGRESS]: [],
        [api.TASK_STATUS.BLOCKED]: [],
        [api.TASK_STATUS.COMPLETED]: [],
        archived: []
    };

    sortedTasks.forEach(task => {
        const status = task.fields.Status || api.TASK_STATUS.PENDING;
        if (statusGroups[status]) {
            statusGroups[status].push(task);
        } else {
            statusGroups[api.TASK_STATUS.PENDING].push(task);
        }
    });

    // Combine active statuses (pending, in_progress, blocked) for drag-drop
    const activeTasks = [
        ...statusGroups[api.TASK_STATUS.PENDING],
        ...statusGroups[api.TASK_STATUS.IN_PROGRESS],
        ...statusGroups[api.TASK_STATUS.BLOCKED]
    ];
    const completedTasks = statusGroups[api.TASK_STATUS.COMPLETED];

    let html = '';

    // Active Tasks Section (sortable)
    if (activeTasks.length > 0 || completedTasks.length === 0) {
        html += `
            <div class="task-group" data-status-group="active">
                <h4 class="task-group-header">Active Tasks (${activeTasks.length})</h4>
                <div class="task-group-list task-sortable" data-status="active">
                    ${activeTasks.map(task => renderTaskCard(task)).join('')}
                </div>
            </div>
        `;
    }

    // Completed Tasks Section (sortable)
    if (completedTasks.length > 0) {
        html += `
            <div class="task-group completed-group" data-status-group="completed">
                <h4 class="task-group-header">${TASK_WORDS.completed} (${completedTasks.length})</h4>
                <div class="task-group-list task-sortable" data-status="completed">
                    ${completedTasks.map(task => renderTaskCard(task)).join('')}
                </div>
            </div>
        `;
    }

    if (statusGroups.archived.length) {
        html += `<details class="task-group task-archived-group">
            <summary class="task-group-header">Archive (${statusGroups.archived.length})</summary>
            <div class="task-group-list">${statusGroups.archived.map(task => renderTaskCard(task)).join('')}</div>
        </details>`;
    }

    return html;
}

/**
 * Render a single task card
 * @param {Object} task - Task record
 * @returns {string} - HTML string for the task card
 */
function renderTaskCard(task) {
    const fields = task.fields || {};
    const name = fields.Name || 'Untitled Task';
    const status = fields.Status || api.TASK_STATUS.PENDING;
    const time = dueOf(task).time;
    const dueDate = fields.DueDate ? formatDate(fields.DueDate) + (time ? `, ${timeWords(fields.DueDate, time)}` : '') : '';
    const collaborators = getTaskCollaboratorLabels(currentProjectId, task.id);
    const isCompleted = status === api.TASK_STATUS.COMPLETED;
    const isArchived = status === 'archived';
    const linkedItemId = fields.LinkedItem ? fields.LinkedItem[0] : null;

    // Phase 4: Check user permissions for task actions
    const currentRole = state.permissions?.currentRole;
    const isLoading = state.permissions?.isLoading !== false;
    const canEditByRole = api.canEdit(currentRole);
    // Fallback: If permissions weren't loaded (direct URL access), use session.isOwned
    const canEditByOwnership = state.session.isOwned === true;
    const canUserEdit = (!isLoading && canEditByRole) || canEditByOwnership;

    // Status badge styling
    const statusBadgeClass = getStatusBadgeClass(status);
    const statusLabel = getStatusLabel(status);

    // Get linked item info
    const linkedItemHtml = linkedItemId ? renderLinkedItemSnippet(linkedItemId) : '';

    // Only show drag handle and actions if user can edit
    const dragHandleHtml = canUserEdit && !isArchived ? `
            <div class="task-card-drag-handle">
                <span class="drag-icon">⋮⋮</span>
            </div>` : '';

    const actionsHtml = canUserEdit ? `
            <div class="task-card-actions">
                <button class="task-edit-btn" data-task-id="${task.id}" title="Edit task">
                    <span>Edit</span>
                </button>
                <button class="task-delete-btn" data-task-id="${task.id}" title="Delete task">
                    <span>&times;</span>
                </button>
            </div>` : '';

    return `
        <div class="task-card ${isCompleted ? 'task-completed' : ''} ${canUserEdit ? '' : 'task-card-readonly'}" data-task-id="${task.id}" data-status="${status}">
            ${dragHandleHtml}
            <div class="task-card-main">
                ${isArchived ? '' : `<div class="task-checkbox">
                    <input type="checkbox"
                           class="task-complete-checkbox"
                           data-task-id="${task.id}"
                           ${isCompleted ? 'checked' : ''}
                           ${canUserEdit ? '' : 'disabled'}>
                </div>`}
                <div class="task-card-content">
                    <span class="task-name ${isCompleted ? 'task-name-completed' : ''}">${escapeHtml(name)}</span>
                    <div class="task-card-meta">
                        <span class="task-status-badge ${statusBadgeClass}">${statusLabel}</span>
                        ${taskPriority(task) ? `<span class="task-priority is-${taskPriority(task).id}" title="Priority: ${taskPriority(task).label}">${taskPriority(task).label}</span>` : ''}
                        ${dueDate ? `<span class="task-due-date">${dueDate}</span>` : ''}
                        ${collaborators.length > 0 ? `<span class="task-collaborators">${collaborators.map(c => `<span class="task-collaborator-tag">${escapeHtml(c)}</span>`).join('')}</span>` : ''}
                    </div>
                    ${linkedItemHtml}
                </div>
            </div>
            ${actionsHtml}
        </div>
    `;
}

/**
 * Render linked item snippet for task card
 * Shows the linked plan item with thumbnail and name
 * @param {string} itemId - The plan item ID
 * @returns {string} - HTML string for linked item display
 */
function renderLinkedItemSnippet(itemId) {
    // Try to get item from state.records.all
    const item = state.records.all.find(r => r.id === itemId);

    if (!item) {
        return `
            <div class="task-linked-item task-linked-item-missing" data-item-id="${itemId}">
                <span class="linked-item-icon">📋</span>
                <span class="linked-item-name">Linked Item</span>
            </div>
        `;
    }

    const itemName = item.fields?.Name || 'Unnamed Item';
    const thumbnail = item.fields?.Attachments?.[0]?.thumbnails?.small?.url || '';
    const isLocked = state.cart.lockedItems?.has(itemId);
    const isIdea = state.cart.items?.has(itemId);
    const typeLabel = isLocked ? 'Plan' : (isIdea ? 'Idea' : 'Item');

    return `
        <div class="task-linked-item" data-item-id="${itemId}" title="Click to view item details">
            ${thumbnail
                ? `<img src="${thumbnail}" alt="${escapeHtml(itemName)}" class="linked-item-thumb" loading="lazy">`
                : `<span class="linked-item-icon">📋</span>`
            }
            <span class="linked-item-name">${escapeHtml(itemName)}</span>
            <span class="linked-item-type-badge">${typeLabel}</span>
        </div>
    `;
}

/**
 * Get CSS class for status badge
 * @param {string} status - Task status
 * @returns {string} - CSS class name
 */
function getStatusBadgeClass(status) {
    switch (status) {
        case api.TASK_STATUS.PENDING:
            return 'status-pending';
        case api.TASK_STATUS.IN_PROGRESS:
            return 'status-in-progress';
        case api.TASK_STATUS.BLOCKED:
            return 'status-blocked';
        case api.TASK_STATUS.COMPLETED:
            return 'status-completed';
        case 'archived':
            return 'status-archived';
        default:
            return 'status-pending';
    }
}

/**
 * Get human-readable label for status
 * @param {string} status - Task status
 * @returns {string} - Human-readable label
 */
function getStatusLabel(status) {
    switch (status) {
        case api.TASK_STATUS.PENDING:
            return TASK_WORDS.pending;
        case api.TASK_STATUS.IN_PROGRESS:
            return TASK_WORDS.in_progress;
        case api.TASK_STATUS.BLOCKED:
            return TASK_WORDS.blocked;
        case api.TASK_STATUS.COMPLETED:
            return TASK_WORDS.completed;
        case 'archived':
            return 'Archive';
        default:
            return TASK_WORDS.pending;
    }
}

/**
 * Format date for display
 * @param {string} dateString - ISO date string
 * @returns {string} - Formatted date string
 */
function formatDate(dateString) {
    if (!dateString) return '';
    try {
        const date = new Date(dateString);
        return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    } catch (e) {
        return dateString;
    }
}

/**
 * Escape HTML to prevent XSS
 * @param {string} str - String to escape
 * @returns {string} - Escaped string
 */
function escapeHtml(str) {
    if (!str) return '';
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
}

/**
 * Attach event listeners to the task manager
 * @param {HTMLElement} container - The container element
 */
function attachEventListeners(container) {
    // Add task button
    const addBtn = container.querySelector('#task-add-btn');
    if (addBtn) {
        addBtn.addEventListener('click', () => showTaskModal());
    }

    // Archive completed tasks button
    const archiveBtn = container.querySelector('#task-archive-completed-btn');
    if (archiveBtn) {
        archiveBtn.addEventListener('click', handleArchiveCompletedTasks);
    }

    // Task card clicks (edit, linked item)
    container.addEventListener('click', handleTaskClick);

    // Checkbox changes (complete/uncomplete)
    container.addEventListener('change', handleCheckboxChange);
}

/**
 * Handle clicks on task cards
 * @param {Event} e - Click event
 */
function handleTaskClick(e) {
    // Phase 4: Check user permissions before allowing edit actions
    const currentRole = state.permissions?.currentRole;
    const isLoading = state.permissions?.isLoading !== false;
    const canEditByRole = api.canEdit(currentRole);
    // Fallback: If permissions weren't loaded (direct URL access), use session.isOwned
    const canEditByOwnership = state.session.isOwned === true;
    const canUserEdit = (!isLoading && canEditByRole) || canEditByOwnership;

    const editBtn = e.target.closest('.task-edit-btn');
    const deleteBtn = e.target.closest('.task-delete-btn');
    const linkedItem = e.target.closest('.task-linked-item');
    const dragHandle = e.target.closest('.task-card-drag-handle');
    const taskCard = e.target.closest('.task-card');

    // Handle linked item click - open item detail (always allowed)
    if (linkedItem) {
        e.stopPropagation();
        const itemId = linkedItem.dataset.itemId;
        if (itemId) {
            // Find the item record and open the detail modal
            const record = state.records.all.find(r => r.id === itemId);
            if (record) {
                showDetailModal(record);
                log('TaskManager', `Opening item detail for: ${record.fields?.Name}`);
            } else {
                log('TaskManager', `Item not found in records: ${itemId}`);
                showToast('Item not found in catalog', 3000);
            }
        }
        return;
    }

    // Ignore clicks on drag handle
    if (dragHandle) {
        return;
    }

    // Block edit/delete actions for viewers
    if (!canUserEdit) {
        if (editBtn || deleteBtn) {
            e.stopPropagation();
            showToast('You have view-only access to this project', 3000);
            return;
        }
        // Viewers can inspect the task and participate in its conversation.
        if (taskCard && !e.target.closest('.task-checkbox')) {
            const task = state.tasks.all.get(taskCard.dataset.taskId);
            if (task) showTaskModal(task);
        }
        return;
    }

    if (editBtn) {
        e.stopPropagation();
        const taskId = editBtn.dataset.taskId;
        const task = state.tasks.all.get(taskId);
        if (task) {
            showTaskModal(task);
        }
    } else if (deleteBtn) {
        e.stopPropagation();
        const taskId = deleteBtn.dataset.taskId;
        handleDeleteTask(taskId);
    } else if (taskCard && !e.target.closest('.task-checkbox')) {
        // Clicking on task card opens edit modal (if user can edit)
        const taskId = taskCard.dataset.taskId;
        const task = state.tasks.all.get(taskId);
        if (task) {
            showTaskModal(task);
        }
    }
}

/**
 * Handle checkbox changes for completing tasks
 * @param {Event} e - Change event
 */
async function handleCheckboxChange(e) {
    if (!e.target.classList.contains('task-complete-checkbox')) return;

    // Phase 4: Check user permissions before allowing status change
    const currentRole = state.permissions?.currentRole;
    const isLoading = state.permissions?.isLoading !== false;
    const canEditByRole = api.canEdit(currentRole);
    // Fallback: If permissions weren't loaded (direct URL access), use session.isOwned
    const canEditByOwnership = state.session.isOwned === true;
    const canUserEdit = (!isLoading && canEditByRole) || canEditByOwnership;

    if (!canUserEdit) {
        e.preventDefault();
        e.target.checked = !e.target.checked; // Revert the checkbox
        showToast('You have view-only access to this project', 3000);
        return;
    }

    const taskId = e.target.dataset.taskId;
    const isChecked = e.target.checked;
    const newStatus = isChecked ? api.TASK_STATUS.COMPLETED : api.TASK_STATUS.PENDING;

    try {
        const updatedTask = await api.updateTask(taskId, { Status: newStatus });
        if (updatedTask) {
            // Update local state
            state.tasks.all.set(taskId, updatedTask);

            // Re-render the task list
            refreshTaskList();

            showToast(isChecked ? 'Task completed!' : 'Task reopened', 2000);
        }
    } catch (error) {
        console.error('Error updating task status:', error);
        // Revert checkbox state
        e.target.checked = !isChecked;
        showToast('Failed to update task', 3000);
    }
}

/**
 * Show the task modal for creating or editing a task
 * @param {Object|null} task - Task to edit, or null for new task
 * @param {{ organize?: { action: string, planId?: string } }} [options] organize: carry on with what was
 *   chosen under Organize while the task was being created
 */
export function showTaskModal(task = null, projectId = null, messageId = null, { organize = null } = {}) {
    disposeTaskDiscussion?.();
    disposeCollaboratorPicker?.();
    document.getElementById('task-modal-overlay')?.remove();
    const previousFocus = document.activeElement;
    editingTaskId = task?.id || null;
    sourceMessageId = messageId; // Store message ID for linking after creation
    const isEditing = !!editingTaskId;
    const fields = task?.fields || {};
    const linkedItemId = fields.LinkedItem ? fields.LinkedItem[0] : '';

    console.log('[UCP-TASK DEBUG] showTaskModal called:', {
        isEditing,
        projectId,
        messageId,
        currentProjectId,
        taskFields: fields
    });

    // Allow external callers to specify project context
    currentProjectId = projectId || fields.ProjectId?.[0] || state.session.id || currentProjectId;
    const canUserEdit = state.session.isOwned === true ||
        (state.permissions?.isLoading === false && api.canEdit(state.permissions.currentRole));
    const readOnly = isEditing && !canUserEdit;
    // The form is the same for new and saved tasks; these choices need an account and edit access.
    const canOrganize = !readOnly && canUserEdit && state.session.user?.isAuthenticated &&
        (!isEditing || (fields.ProjectId?.length === 1 && fields.ProjectId[0] === currentProjectId));
    const canMove = isEditing && canOrganize;
    const sourcePlanId = currentProjectId;
    let moveInProgress = false;

    // Build plan items dropdown options (locked items + ideas from the current plan)
    const planItemsOptions = buildPlanItemsOptions(linkedItemId);

    // Create modal HTML
    const modalHtml = `
        <div id="task-modal-overlay" class="task-modal-overlay" data-task-id="${escapeHtml(editingTaskId || '')}">
            <div class="task-modal" role="dialog" aria-modal="true" aria-labelledby="task-modal-title" tabindex="-1">
                <div class="task-modal-header">
                    <h3 id="task-modal-title">${isEditing ? (readOnly ? 'View Task' : 'Edit Task') : 'New Task'}</h3>
                    ${isEditing ? `<span class="task-modal-collab">${collabSupHTML('task', task.id, fields.Name || 'this task')}</span>` : ''}
                    <button class="task-modal-close" id="task-modal-close" aria-label="Close task">&times;</button>
                </div>
                <form id="task-form" class="task-form">
                    <div class="task-form-group">
                        <label for="task-name">Task Name *</label>
                        <input type="text" id="task-name" name="name"
                               value="${escapeHtml(fields.Name || '')}"
                               placeholder="Enter task name" required>
                    </div>
                    <div class="task-form-group">
                        <label for="task-description">Description</label>
                        <textarea id="task-description" name="description"
                                  placeholder="Add a description (optional)"
                                  rows="3">${escapeHtml(fields.Description || '')}</textarea>
                    </div>
                    <div class="task-form-row">
                        <div class="task-form-group">
                            <label for="task-status">Status</label>
                            <div class="task-status-select-wrapper">
                                <span class="task-status-indicator" id="task-status-indicator"></span>
                                <select id="task-status" name="status">
                                    <option value="${api.TASK_STATUS.PENDING}" ${fields.Status === api.TASK_STATUS.PENDING || !fields.Status ? 'selected' : ''}>${TASK_WORDS.pending}</option>
                                    <option value="${api.TASK_STATUS.IN_PROGRESS}" ${fields.Status === api.TASK_STATUS.IN_PROGRESS ? 'selected' : ''}>${TASK_WORDS.in_progress}</option>
                                    <option value="${api.TASK_STATUS.BLOCKED}" ${fields.Status === api.TASK_STATUS.BLOCKED ? 'selected' : ''}>${TASK_WORDS.blocked}</option>
                                    <option value="${api.TASK_STATUS.COMPLETED}" ${fields.Status === api.TASK_STATUS.COMPLETED ? 'selected' : ''}>${TASK_WORDS.completed}</option>
                                    ${isEditing ? `<option value="archived" ${fields.Status === 'archived' ? 'selected' : ''} ${!state.session.user?.isAuthenticated && fields.Status !== 'archived' ? 'disabled' : ''}>Archive</option>` : ''}
                                </select>
                            </div>
                        </div>
                        <div class="task-form-group">
                            <label for="task-priority">Priority</label>
                            <select id="task-priority" name="priority">${priorityOptions(task)}</select>
                        </div>
                        <div class="task-form-group">
                            <label for="task-due-date">Due Date</label>
                            <input type="date" id="task-due-date" name="dueDate"
                                   value="${fields.DueDate || ''}">
                            <label for="task-due-time" class="task-due-time-label">Time (optional, Pacific)</label>
                            <input type="time" id="task-due-time" name="dueTime" value="${dueOf(task).time || ''}"${fields.DueDate ? '' : ' disabled'}>
                        </div>
                    </div>
                    <div class="task-form-group">
                        <label for="task-collaborator-input">Collaborators</label>
                        <div class="task-collaborators-container">
                            <div class="task-collaborator-chips" id="task-collaborator-chips"></div>
                            <select id="task-collaborator-input" class="task-collaborator-input" aria-describedby="task-collaborator-hint" disabled></select>
                        </div>
                        <small class="task-form-hint" id="task-collaborator-hint" role="status">Loading plan collaborators…</small>
                    </div>
                    <div class="task-form-group">
                        <label for="task-linked-item">Organize</label>
                        <select id="task-linked-item" name="linkedItem">
                            <optgroup label="Link Plan Item">
                                <option value="">-- No linked item --</option>
                                ${planItemsOptions}
                            </optgroup>
                            ${canOrganize ? `<optgroup label="Plan actions"><option value="${MOVE_OPTION}">${planHtml(isEditing ? 'Move to another {plan}…' : 'Create in another {plan}…')}</option><option value="${CATALOG_ITEM_OPTION}">Make it a catalog item…</option></optgroup>` : ''}
                        </select>
                        <small class="task-form-hint">${planHtml(!canOrganize ? 'Link a {plan} item to this task' : isEditing ? 'Link a {plan} item, move this task to another {plan}, or make it a catalog item' : 'Link a {plan} item, create this task in another {plan}, or make it a catalog item')}</small>
                    </div>
                    ${canOrganize && !isEditing ? `
                    <div class="task-form-group task-move-panel" id="task-create-in-plan" hidden>
                        <label for="task-create-destination">${planHtml('Create in another {plan}')}</label>
                        <select id="task-create-destination" aria-describedby="task-create-hint task-create-status" disabled></select>
                        <small class="task-form-hint" id="task-create-hint">${planHtml(messageId ? 'The chat this task comes from moves with it, along with its replies and reactions, and becomes visible to that {plan}’s collaborators.' : 'The task is added to that {plan} instead of this one.')}</small>
                        <p class="task-form-hint" id="task-create-status" role="status"></p>
                    </div>
                    <p class="task-form-hint" id="task-create-catalog" role="status" hidden>After the task is created, you can review its catalog name and description.</p>` : ''}
                    ${canMove ? `
                    <div class="task-form-group task-move-panel" hidden>
                        <label for="task-move-destination">Move to another plan</label>
                        <select id="task-move-destination" aria-describedby="task-move-hint task-move-status" disabled></select>
                        <small class="task-form-hint" id="task-move-hint">Item links are cleared. If this task came from a chat, that chat, its replies, and its reactions move with it and become visible to the destination plan’s collaborators. Community posts stay where they are.</small>
                        <p class="task-form-hint" id="task-move-status" role="status"></p>
                        <div class="task-move-assignment-choice" hidden>
                            <p id="task-move-assignment-prompt" role="status"></p>
                            <ul id="task-move-assignment-people"></ul>
                            <button type="button" class="task-save-btn" id="task-move-invite">Invite and Move</button>
                            <button type="button" class="task-cancel-btn" id="task-move-unassign">Move Without Missing Collaborators</button>
                        </div>
                        <button type="button" class="task-cancel-btn" id="task-move-cancel">Back</button>
                        <button type="button" class="task-save-btn" id="task-move-confirm" disabled>Move Task</button>
                    </div>` : ''}
                    ${canMove ? `
                    <div class="task-form-group task-catalog-panel" hidden>
                        <label for="task-catalog-name">Make it a catalog item</label>
                        <input type="text" id="task-catalog-name" maxlength="200" aria-describedby="task-catalog-hint task-catalog-status">
                        <textarea id="task-catalog-description" rows="3" aria-label="Catalog item description"></textarea>
                        <small class="task-form-hint" id="task-catalog-hint"></small>
                        <p class="task-form-hint" id="task-catalog-status" role="status"></p>
                        <button type="button" class="task-cancel-btn" id="task-catalog-cancel">Back</button>
                        <button type="button" class="task-save-btn" id="task-catalog-confirm">Create Catalog Item</button>
                    </div>` : ''}
                    <div class="task-form-actions">
                        <button type="button" class="task-cancel-btn" id="task-cancel-btn">Cancel</button>
                        <button type="submit" class="task-save-btn">${isEditing ? 'Save Changes' : 'Create Task'}</button>
                    </div>
                </form>
                ${isEditing ? '<section class="task-discussion" aria-label="Task discussion"></section>' : '<p class="task-discussion-hint">Save the task to add replies and reactions.</p>'}
            </div>
        </div>
    `;

    // Insert modal into DOM
    document.body.insertAdjacentHTML('beforeend', modalHtml);

    // Attach modal event listeners
    const overlay = document.getElementById('task-modal-overlay');
    const sharing = isEditing && currentProjectId === state.session.id ? guestSharingButton('task', task.id) : null;
    if (sharing) overlay.querySelector('.task-modal-close').before(sharing);
    const closeBtn = document.getElementById('task-modal-close');
    const cancelBtn = document.getElementById('task-cancel-btn');
    const form = document.getElementById('task-form');

    const picker = mountTaskCollaboratorPicker(form, {
        planId: sourcePlanId, taskId: task?.id, readOnly
    });
    disposeCollaboratorPicker = picker.dispose;
    if (readOnly) {
        form.querySelectorAll('input, textarea, select, button').forEach(el => {
            if (el !== cancelBtn) el.disabled = true;
        });
        form.querySelector('button[type="submit"]').hidden = true;
        cancelBtn.textContent = 'Close';
    }
    const cleanupDiscussion = isEditing ? mountTaskDiscussion(
        overlay.querySelector('.task-discussion'), task, currentProjectId, getCurrentUser,
        change => {
            if (change?.message) addPlanMessage(change.message);
            if (change?.reactions) setPlanMessageReactions(change.id, change.reactions);
            if (!change?.started) window.dispatchEvent(new CustomEvent('task-discussion-updated'));
        },
        {
            summaryHTML: (id, title) => collabSupHTML('message', id, title),
            contentHTML: text => formatMessageContent(text),
            openReactions: id => openCollabReactions('message', id, { showAll: true }),
            readOnly: isPlanReadOnly,
            subscribe: fn => {
                const update = () => fn(getPlanMessages());
                window.addEventListener('open-conversations-updated', update);
                return () => window.removeEventListener('open-conversations-updated', update);
            }
        }
    ) : null;
    const replies = overlay.querySelector('.task-discussion');
    // From 💬 on a task: go to its replies. The keyboard only comes up for a new reply.
    replies?.addEventListener('show-replies', ({ detail }) => {
        const show = () => {
            if (!replies.isConnected) return;
            replies.scrollIntoView({ block: 'start' });
            const box = replies.querySelector('textarea');
            if (detail?.write && box && !box.disabled) box.focus();
        };
        show();
        if (replies.querySelector('.task-discussion-message, .task-discussion-empty')) return;
        const loaded = new MutationObserver(() => {
            loaded.disconnect();
            setTimeout(show, 50); // once the box can be used
        });
        loaded.observe(replies.querySelector('.task-discussion-messages'), { childList: true });
    });
    disposeTaskDiscussion = cleanupDiscussion;

    // Close modal handlers
    const closeModal = () => {
        if (moveInProgress) return;
        cleanupDiscussion?.();
        disposeTaskDiscussion = null;
        picker.dispose();
        disposeCollaboratorPicker = null;
        overlay.classList.remove('active');
        previousFocus?.focus();
        setTimeout(() => overlay.remove(), 300);
        editingTaskId = null;
        sourceMessageId = null;
    };

    overlay.addEventListener('keydown', event => {
        if (event.key === 'Escape') { event.stopPropagation(); closeModal(); }
        if (event.key !== 'Tab') return;
        const focusable = [...overlay.querySelectorAll('button, input, textarea, select, [tabindex="0"]')]
            .filter(el => !el.disabled && !el.hidden && el.getClientRects().length);
        const first = focusable[0];
        const last = focusable.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    });
    closeBtn.addEventListener('click', closeModal);
    cancelBtn.addEventListener('click', closeModal);
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) closeModal();
    });

    // Form submit handler
    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!readOnly && !moveInProgress) await handleTaskSubmit(form, closeModal, picker, sourcePlanId);
    });

    if (canMove) {
        const moveTo = setupTaskMove(form, task, sourcePlanId, closeModal, busy => { moveInProgress = busy; }, picker);
        setupTaskCatalogItem(form, task);
        if (organize?.action === MOVE_OPTION) void moveTo(organize.planId);
        if (organize?.action === CATALOG_ITEM_OPTION) chooseOrganize(form, CATALOG_ITEM_OPTION);
    } else if (canOrganize) setupCreateOrganize(form, sourcePlanId);

    // Setup status indicator color sync
    const statusSelect = document.getElementById('task-status');
    const statusIndicator = document.getElementById('task-status-indicator');
    if (statusSelect && statusIndicator) {
        const STATUS_COLORS = {
            'pending': '#ffc107',
            'in_progress': '#007bff',
            'blocked': '#dc3545',
            'completed': '#28a745',
            'archived': '#64748b'
        };
        const updateIndicator = () => {
            statusIndicator.style.background = STATUS_COLORS[statusSelect.value] || STATUS_COLORS['pending'];
        };
        updateIndicator(); // Set initial color
        statusSelect.addEventListener('change', updateIndicator);
    }

    // A time is for a day, so it waits for the date.
    const [dueDate, dueTime] = ['#task-due-date', '#task-due-time'].map(selector => form.querySelector(selector));
    const allowTime = () => { dueTime.disabled = !dueDate.value; };
    ['input', 'change'].forEach(name => dueDate.addEventListener(name, allowTime));
    if (isEditing) followTaskInForm(form, task);

    // Show modal with animation
    requestAnimationFrame(() => {
        overlay.classList.add('active');
    });

    // Focus on close button instead of the name input to prevent the on-screen
    // keyboard from opening automatically on mobile when opening a task.
    closeBtn.focus({ preventScroll: true });
}

const CATALOG_ITEM_OPTION = 'make-catalog-item';
const MOVE_OPTION = 'move-to-plan';

function priorityOptions(task) {
    const current = taskPriority(task);
    const saved = task?.fields?.Priority || '';
    // The saved value is kept as it is unless someone chooses another.
    const other = saved && !current ? `<option value="${escapeHtml(saved)}" selected>${escapeHtml(saved)}</option>` : '';
    return other + PRIORITY_ORDER.map(({ id, label }) =>
        `<option value="${id || ''}" ${!other && id === (current?.id || null) ? 'selected' : ''}>${label}</option>`).join('');
}

function chooseOrganize(form, value) {
    const organize = form.querySelector('#task-linked-item');
    organize.value = value;
    organize.dispatchEvent(new Event('change'));
}

// Organize while creating: the task is saved first, then the saved task's own window
// carries on with the move or the catalog item, so both work the same way everywhere.
function setupCreateOrganize(form, sourcePlanId) {
    const organize = form.querySelector('#task-linked-item');
    const panel = form.querySelector('#task-create-in-plan');
    const destination = form.querySelector('#task-create-destination');
    const status = form.querySelector('#task-create-status');
    const catalogNote = form.querySelector('#task-create-catalog');
    let loading = false;
    form.dataset.linkedItem = organize.value;

    organize.addEventListener('change', async () => {
        const moving = organize.value === MOVE_OPTION;
        panel.hidden = !moving;
        destination.required = moving;
        catalogNote.hidden = organize.value !== CATALOG_ITEM_OPTION;
        if (!moving && catalogNote.hidden) form.dataset.linkedItem = organize.value;
        if (!moving || loading || destination.value) return;
        loading = true;
        destination.disabled = true;
        destination.replaceChildren(new Option(planText('Loading {plans}…'), ''));
        status.textContent = '';
        try {
            const plans = await api.fetchTaskMoveDestinations(sourcePlanId);
            fillPlanChoices(destination, plans, planText(plans.length ? 'Choose a {plan}…' : 'No other {plans}'));
            destination.disabled = !plans.length;
            if (!plans.length) status.textContent = planText('You don’t have edit access to any other {plan}.');
        } catch (error) {
            destination.replaceChildren(new Option(planText('No {plans} loaded'), ''));
            status.textContent = `${error.message || planText('Unable to load {plans}.')} Choose this option again to retry.`;
            organize.value = form.dataset.linkedItem;
        } finally {
            loading = false;
        }
    });
}

// Organize → "Make it a catalog item…": turns the task (and so the chat it came
// from) into an item in the current shop's catalog. Store publishers add it to
// the catalog straight away; everyone else sends it as a suggestion that a
// publisher reviews, like any other catalog suggestion. The task itself is kept.
function setupTaskCatalogItem(form, task) {
    const organize = form.querySelector('#task-linked-item');
    const panel = form.querySelector('.task-catalog-panel');
    const movePanel = form.querySelector('.task-move-panel');
    const nameInput = form.querySelector('#task-catalog-name');
    const descInput = form.querySelector('#task-catalog-description');
    const hint = form.querySelector('#task-catalog-hint');
    const status = form.querySelector('#task-catalog-status');
    const cancel = form.querySelector('#task-catalog-cancel');
    const confirmBtn = form.querySelector('#task-catalog-confirm');
    if (!organize || !panel) return;
    let linkedItem = organize.value;
    let busy = false;

    const shop = state.stores.all.find(s => s.id === state.ui.activeShopId);
    const shopName = shop?.fields?.Name || 'this shop';

    organize.addEventListener('change', async () => {
        if (organize.value !== CATALOG_ITEM_OPTION) {
            if (organize.value !== MOVE_OPTION) linkedItem = organize.value;
            panel.hidden = true;
            return;
        }
        organize.value = linkedItem;
        if (movePanel) movePanel.hidden = true;
        panel.hidden = false;
        const publisher = api.userHasPublishPermission();
        nameInput.value = form.querySelector('#task-name')?.value.trim() || task?.fields?.Name || '';
        descInput.value = form.querySelector('#task-description')?.value.trim() || task?.fields?.Description || '';
        hint.textContent = publisher
            ? `Adds this as an item in the ${shopName} catalog. The task and its chat stay here.`
            : `Sends this to ${shopName} as a catalog suggestion for a store publisher to review. The task and its chat stay here.`;
        confirmBtn.textContent = publisher ? 'Create Catalog Item' : 'Suggest Catalog Item';
        confirmBtn.disabled = false;
        status.textContent = '';
        nameInput.focus();
        const existing = await getTaskCatalogItem(task.id);
        if (existing && !panel.hidden) {
            const label = existing.catalogStatus === 'published' ? 'in the catalog' : existing.catalogStatus === 'pending' ? 'awaiting review' : 'a community idea';
            status.textContent = `This task is already a catalog item: “${existing.name}” (${label}).`;
            confirmBtn.disabled = true;
        }
    });

    cancel.addEventListener('click', () => {
        panel.hidden = true;
        organize.focus();
    });

    confirmBtn.addEventListener('click', async () => {
        if (busy) return;
        const name = nameInput.value.trim();
        if (!name) { status.textContent = 'Give the catalog item a name.'; nameInput.focus(); return; }
        if (!state.ui.activeShopId) { status.textContent = 'Open a shop first.'; return; }
        busy = true;
        confirmBtn.disabled = true;
        status.textContent = 'Saving…';
        const publisher = api.userHasPublishPermission();
        const record = {
            id: `task-${task.id}`,
            isManual: true,
            publicSource: 'custom',
            originTaskId: task.id,
            fields: {
                Name: name,
                Description: descInput.value.trim(),
                'Item Type': 'Bookable Item',
                Status: 'Available',
                Stores: [state.ui.activeShopId]
            }
        };
        const result = publisher ? await setRecordCatalogMembership(record, true) : await suggestRecordForCatalog(record);
        busy = false;
        if (result.ok) {
            status.textContent = publisher ? `Added “${name}” to the ${shopName} catalog.` : `Sent “${name}” to ${shopName} for review.`;
            showToast(status.textContent, 5000, 'success');
            if (!publisher) window.dispatchEvent(new CustomEvent('public-catalog-refresh'));
        } else {
            confirmBtn.disabled = false;
            status.textContent = result.error === 'Login required' ? 'Sign in to continue.' : (result.error || 'Could not create the catalog item.');
        }
    });
}

function setupTaskMove(form, task, sourcePlanId, closeModal, setBusy, picker) {
    const organize = form.querySelector('#task-linked-item');
    const panel = form.querySelector('.task-move-panel');
    const destination = form.querySelector('#task-move-destination');
    const status = form.querySelector('#task-move-status');
    const cancel = form.querySelector('#task-move-cancel');
    const move = form.querySelector('#task-move-confirm');
    const save = form.querySelector('button[type="submit"]');
    const choice = form.querySelector('.task-move-assignment-choice');
    const prompt = form.querySelector('#task-move-assignment-prompt');
    const people = form.querySelector('#task-move-assignment-people');
    const invite = form.querySelector('#task-move-invite');
    const unassign = form.querySelector('#task-move-unassign');
    const savedForm = JSON.stringify(getTaskFormData(form, picker));
    let assignmentPreview;
    let linkedItem = organize.value;
    let loading = false;

    function resetChoice() {
        choice.hidden = true;
        move.hidden = false;
        assignmentPreview = undefined;
    }

    organize.addEventListener('change', async () => {
        // Handled by setupTaskCatalogItem, which restores the linked item.
        if (organize.value === CATALOG_ITEM_OPTION) { panel.hidden = true; return; }
        resetChoice();
        if (organize.value !== MOVE_OPTION) {
            linkedItem = organize.value;
            panel.hidden = true;
            return;
        }
        organize.value = linkedItem;
        panel.hidden = false;
        await loadPlans();
    });
    async function loadPlans() {
        if (loading) return;
        loading = true;
        destination.disabled = move.disabled = true;
        destination.replaceChildren(new Option(planText('Choose a {plan}…'), ''));
        status.textContent = planText('Loading {plans}…');
        try {
            const plans = await api.fetchTaskMoveDestinations(sourcePlanId);
            if (plans.length) {
                fillPlanChoices(destination, plans, planText('Choose a {plan}…'));
                destination.disabled = false;
                status.textContent = '';
                if (!panel.hidden && document.activeElement === organize) destination.focus();
            } else {
                status.textContent = 'No other plans you can edit.';
            }
        } catch (error) {
            status.textContent = error.message || 'Unable to load plans. Select the move action to retry.';
        } finally {
            loading = false;
        }
    }
    cancel.addEventListener('click', () => {
        panel.hidden = true;
        resetChoice();
        organize.focus();
    });
    destination.addEventListener('change', () => {
        resetChoice();
        move.disabled = !destination.value;
        status.textContent = '';
    });
    async function runMove(assignmentChoice) {
        if (!destination.value || save.disabled || move.disabled || form.inert) return;
        if (JSON.stringify(getTaskFormData(form, picker)) !== savedForm || picker.rosterChanges()) {
            status.textContent = 'Save or undo your edits before moving this task.';
            return;
        }
        setBusy(true);
        form.inert = true;
        move.textContent = 'Moving…';
        status.textContent = '';
        try {
            if (!assignmentChoice) {
                assignmentPreview = await api.previewTaskMoveAssignments(task.id, sourcePlanId, destination.value);
                if (assignmentPreview.missing) {
                    const { missing, invitable } = assignmentPreview;
                    prompt.textContent = `${missing} ${missing === 1 ? 'assignee is' : 'assignees are'} not on the destination plan. ` +
                        (invitable ? 'Send invitations and keep eligible assignments, or move without these assignees.' : 'You can move without these assignees, or go back.');
                    if (invitable && invitable < missing) prompt.textContent += ' Assignees without an available email won’t carry over.';
                    people.replaceChildren(...assignmentPreview.people.map(person => {
                        const item = document.createElement('li');
                        item.textContent = person.canInvite ? person.label : `${person.label} · Can’t invite`;
                        return item;
                    }));
                    choice.hidden = false;
                    move.hidden = true;
                    invite.hidden = !invitable;
                    return;
                }
            }
            const planName = destination.selectedOptions[0].textContent;
            const result = await api.moveTaskToPlan(task.id, sourcePlanId, destination.value, assignmentChoice, assignmentPreview?.fingerprint);
            void loadTaskCollaborators(sourcePlanId, { force: true }).catch(() => null);
            void loadTaskCollaborators(destination.value, { force: true }).catch(() => null);
            broadcastTaskMoved(sourcePlanId, result);
            if (currentProjectId === sourcePlanId && state.session.id === sourcePlanId) {
                handleRealtimeTaskUpdate('deleted', { id: task.id });
            }
            setBusy(false);
            if (form.isConnected) closeModal();
            showToast(`Task moved to ${planName}`, 3000);
            workDone({ kind: 'task', how: 'moved', name: planName });
        } catch (error) {
            resetChoice();
            status.textContent = error.message || 'Unable to move the task. Please try again.';
        } finally {
            setBusy(false);
            form.inert = false;
            move.textContent = 'Move Task';
            if (status.textContent) move.focus();
            else if (!choice.hidden) (invite.hidden ? unassign : invite).focus();
        }
    }
    move.addEventListener('click', () => void runMove());
    invite.addEventListener('click', () => void runMove('invite'));
    unassign.addEventListener('click', () => void runMove('remove'));

    /** Carry on with a move chosen while the task was being created. */
    return async function moveTo(planId) {
        panel.hidden = false;
        await loadPlans();
        if (![...destination.options].some(option => option.value === planId)) {
            status.textContent ||= planText('The task was created here. Choose a {plan} to move it to.');
            return;
        }
        destination.value = planId;
        move.disabled = false;
        await runMove();
        if (form.isConnected && status.textContent) status.textContent = `The task was created here but hasn’t moved. ${status.textContent}`;
    };
}

/**
 * Build plan items dropdown options HTML
 * Uses items from the current plan (locked items + ideas) instead of full catalog
 * @param {string} selectedItemId - Currently selected item ID
 * @returns {string} - HTML string for dropdown options
 */
function buildPlanItemsOptions(selectedItemId = '') {
    // Gather plan items: locked items (confirmed) + ideas (favorites)
    const planItemIds = new Set();
    if (state.cart.lockedItems) {
        state.cart.lockedItems.forEach((info, id) => planItemIds.add(id));
    }
    if (state.cart.items) {
        state.cart.items.forEach((info, id) => planItemIds.add(id));
    }
    if (selectedItemId) {
        planItemIds.add(selectedItemId);
    }

    if (planItemIds.size === 0) {
        return '<option value="" disabled>No plan items available</option>';
    }

    // Build option entries from plan item IDs
    const planItems = [];
    planItemIds.forEach(itemId => {
        const record = state.records.all.find(r => r.id === itemId) ||
            (itemId === selectedItemId ? { id: itemId, fields: { Name: 'Selected Item' } } : null);
        if (record) {
            planItems.push(record);
        }
    });

    // Sort items alphabetically by name
    planItems.sort((a, b) => {
        const nameA = (a.fields?.Name || '').toLowerCase();
        const nameB = (b.fields?.Name || '').toLowerCase();
        return nameA.localeCompare(nameB);
    });

    return planItems.map(item => {
        const itemId = item.id;
        const itemName = item.fields?.Name || 'Unnamed Item';
        const isLocked = state.cart.lockedItems.has(itemId);
        const typeLabel = isLocked ? 'Plan' : 'Idea';
        const isSelected = itemId === selectedItemId ? 'selected' : '';
        const displayName = `${itemName} (${typeLabel})`;

        return `<option value="${itemId}" ${isSelected}>${escapeHtml(displayName)}</option>`;
    }).join('');
}

/**
 * Saving sends the whole form, so when someone else changes the task while it is open,
 * the parts this person hasn't touched follow. What they have written stays.
 */
function followTaskInForm(form, task) {
    const inputs = { Name: '#task-name', Description: '#task-description', Status: '#task-status', DueDate: '#task-due-date', DueTime: '#task-due-time', Priority: '#task-priority' };
    const valueOf = (from, field) => from?.fields?.[field] || (field === 'Status' ? api.TASK_STATUS.PENDING : '');
    let known = task;
    const follow = () => {
        if (!form.isConnected) { window.removeEventListener('tasks-state-updated', follow); return; }
        const latest = state.tasks.all.get(task.id);
        if (!latest || latest === known) return;
        for (const [field, selector] of Object.entries(inputs)) {
            const input = form.querySelector(selector);
            if (!input || input.value !== valueOf(known, field) || valueOf(latest, field) === valueOf(known, field)) continue;
            input.value = valueOf(latest, field);
            input.dispatchEvent(new Event('change'));
        }
        known = latest;
    };
    window.addEventListener('tasks-state-updated', follow);
}

function getTaskFormData(form, picker) {
    const formData = new FormData(form);
    const chosen = formData.get('linkedItem');
    const linkedItemValue = chosen === MOVE_OPTION ? null : chosen === CATALOG_ITEM_OPTION ? form.dataset.linkedItem : chosen;

    return {
        Name: formData.get('name')?.trim(),
        Description: formData.get('description')?.trim(),
        Status: formData.get('status'),
        DueDate: formData.get('dueDate') || null,
        DueTime: (formData.get('dueDate') && formData.get('dueTime')) || null,
        Priority: formData.get('priority') || null,
        LinkedItem: linkedItemValue || null
    };
}

async function handleTaskSubmit(form, closeModal, picker, planId) {
    const taskData = getTaskFormData(form, picker);
    const refs = picker.rosterChanges();
    const action = form.querySelector('#task-linked-item').value; // a saved task's form never stays on these two
    const organize = action === MOVE_OPTION ? { action, planId: form.querySelector('#task-create-destination').value }
        : action === CATALOG_ITEM_OPTION ? { action } : null;
    if (organize?.action === MOVE_OPTION && !organize.planId) {
        showToast(planText('Choose the {plan} to create this task in.'), 3000);
        return;
    }
    const previousStatus = editingTaskId && state.tasks.all.get(editingTaskId)?.fields?.Status;
    if (editingTaskId && (previousStatus === 'archived') !== (taskData.Status === 'archived') && !state.session.user?.isAuthenticated) {
        showToast('Sign in to archive or restore tasks.', 3000);
        return;
    }
    if (!taskData.Name) {
        showToast('Task name is required', 3000);
        return;
    }

    // Disable form while saving
    const saveBtn = form.querySelector('button[type="submit"]');
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving...';

    try {
        let result;
        if (editingTaskId) {
            // Update existing task
            result = await api.updateTask(editingTaskId, taskData);
        } else {
            // Create new task - assign order at end of list
            const maxOrder = currentTasks.reduce((max, t) => {
                const order = t.fields.Order ?? 0;
                return Math.max(max, order);
            }, 0);
            taskData.Order = maxOrder + 1;
            result = await api.createTask(currentProjectId, taskData);
        }

        if (result) {
            let assignmentError;
            if (refs) {
                try { await saveTaskCollaborators(planId, result.id, refs); }
                catch (error) { assignmentError = error; }
                const assignee = state.tasks.all.get(result.id)?.fields?.Assignee;
                if (assignee !== undefined) result = { ...result, fields: { ...result.fields, Assignee: assignee } };
            }
            // Update local state
            state.tasks.all.set(result.id, result);

            // Refresh the task list
            await refreshTaskList();

            // Bidirectional link: sync task's LinkedItem to the linked comment's Item Link
            const linkedItemId = result.fields?.LinkedItem?.[0] || null;
            const commentTaskLinks = state.eventDetails.combined.get('_commentTaskLinks') || {};

            // Phase 5: Broadcast the change to other collaborators
            if (editingTaskId) {
                broadcastTaskUpdated(result, taskData);

                // Dispatch event so UCP badges update with new name/status
                window.dispatchEvent(new CustomEvent('task-updated-in-chat', {
                    detail: { taskId: result.id, task: result }
                }));

                // Bidirectional: if this task has a linked comment, sync the Item Link
                const linkedMessageId = Object.keys(commentTaskLinks).find(
                    msgId => commentTaskLinks[msgId] === result.id
                );
                if (linkedMessageId && linkedItemId?.startsWith('rec')) {
                    api.updateChatMessageItemLink(linkedMessageId, linkedItemId).catch(err =>
                        console.warn('[TaskManager] Failed to sync comment Item Link:', err)
                    );
                }
            } else {
                broadcastTaskCreated(result);

                // Save comment-to-task link if this task was created from a chat message
                if (sourceMessageId) {
                    console.log('[UCP-TASK DEBUG] Saving comment-task link:', {
                        messageId: sourceMessageId,
                        taskId: result.id,
                        taskName: result.fields?.Name
                    });
                    const linksObj = state.eventDetails.combined.get('_commentTaskLinks') || {};
                    linksObj[sourceMessageId] = result.id;
                    state.eventDetails.combined.set('_commentTaskLinks', linksObj);

                    // Apply SourceCommentId to the in-memory task object
                    if (!result.fields) result.fields = {};
                    result.fields.SourceCommentId = sourceMessageId;

                    // Persist the link to Airtable via session save
                    triggerSave();

                    console.log('[UCP-TASK DEBUG] Comment-task link saved. All links:', linksObj);

                    // Auto-affiliate task to comment's item if task has no LinkedItem
                    let finalLinkedItemId = linkedItemId;
                    const moving = organize?.action === MOVE_OPTION; // item links are cleared by the move
                    if (!moving && !finalLinkedItemId && typeof getTaskThreadRoots === 'function') {
                        const { itemIdsByTask } = getTaskThreadRoots();
                        const inferredItem = [...(itemIdsByTask?.get(result.id) || [])][0];
                        if (inferredItem) {
                            finalLinkedItemId = inferredItem;
                            result.fields.LinkedItem = [inferredItem];
                            state.tasks.all.set(result.id, result);
                            api.updateTask(result.id, { LinkedItem: inferredItem }).catch(err =>
                                console.warn('[TaskManager] Failed to sync task LinkedItem from comment:', err)
                            );
                        }
                    }

                    // Bidirectional: sync task's LinkedItem to the comment's Item Link
                    if (!moving && finalLinkedItemId?.startsWith('rec')) {
                        api.updateChatMessageItemLink(sourceMessageId, finalLinkedItemId).catch(err =>
                            console.warn('[TaskManager] Failed to sync comment Item Link:', err)
                        );
                    }

                    // Dispatch a custom event so the UCP can update its UI
                    window.dispatchEvent(new CustomEvent('task-created-from-message', {
                        detail: { messageId: sourceMessageId, taskId: result.id, task: result }
                    }));

                    sourceMessageId = null; // Reset after use
                }
            }

            if (assignmentError) {
                editingTaskId = result.id;
                saveBtn.disabled = false;
                saveBtn.textContent = 'Retry Saving Collaborators';
                showToast(`Task saved. ${assignmentError.message}`, 5000);
                return;
            }
            const wasEditing = !!editingTaskId;
            closeModal();
            if (organize) {
                showTaskModal(state.tasks.all.get(result.id) || result, planId, null, { organize });
                return;
            }
            showToast(result.fields?.Status === 'archived' && previousStatus !== 'archived' ? 'Task archived.'
                : previousStatus === 'archived' && result.fields?.Status !== 'archived' ? 'Task restored.'
                : wasEditing ? 'Task updated!' : 'Task created!', 2000);
        } else {
            throw new Error('Failed to save task');
        }
    } catch (error) {
        console.error('Error saving task:', error);
        showToast('Failed to save task. Please try again.', 3000);
        saveBtn.disabled = false;
        saveBtn.textContent = editingTaskId ? 'Save Changes' : 'Create Task';
    }
}

/**
 * Handle task deletion
 * @param {string} taskId - The task ID to delete
 */
async function handleDeleteTask(taskId) {
    const task = state.tasks.all.get(taskId);
    const taskName = task?.fields?.Name || 'this task';

    if (!confirm(`Are you sure you want to delete "${taskName}"?`)) {
        return;
    }

    try {
        const success = await api.deleteTask(taskId);
        if (success) {
            // Remove from local state
            state.tasks.all.delete(taskId);

            // Phase 5: Broadcast the deletion to other collaborators
            broadcastTaskDeleted(taskId, taskName);

            // Refresh the task list
            await refreshTaskList();

            showToast('Task deleted', 2000);
        } else {
            throw new Error('Failed to delete task');
        }
    } catch (error) {
        console.error('Error deleting task:', error);
        showToast('Failed to delete task. Please try again.', 3000);
    }
}

/**
 * Handle archiving (deleting) all completed tasks
 */
async function handleArchiveCompletedTasks() {
    const completedTasks = currentTasks.filter(t => t.fields?.Status === api.TASK_STATUS.COMPLETED);

    if (completedTasks.length === 0) {
        showToast('No completed tasks to clear', 2000);
        return;
    }

    const confirmed = confirm(
        `Remove ${completedTasks.length} completed task${completedTasks.length !== 1 ? 's' : ''}?\n\nThis cannot be undone.`
    );

    if (!confirmed) return;

    showToast('Clearing completed tasks...', 2000);

    try {
        const result = await api.archiveCompletedTasks(currentProjectId);

        if (result.success > 0) {
            // Remove from local state
            completedTasks.forEach(task => {
                state.tasks.all.delete(task.id);
            });

            // Refresh the task list
            await refreshTaskList();

            showToast(`Cleared ${result.success} completed task${result.success !== 1 ? 's' : ''}`, 3000);
        } else if (result.failed > 0) {
            showToast('Failed to clear some tasks', 3000);
        } else {
            showToast('No completed tasks to clear', 2000);
        }
    } catch (error) {
        console.error('Error archiving completed tasks:', error);
        showToast('Failed to clear completed tasks', 3000);
    }
}

/**
 * Refresh the task list by fetching from API
 */
async function refreshTaskList() {
    if (!currentProjectId) return;

    // Cleanup existing Sortable instances before re-rendering
    cleanupSortables();

    try {
        const apiTasks = await loadProjectTasks(currentProjectId, api.fetchTasks, { force: true });

        // Merge API results with locally-known tasks to prevent data loss
        // This handles the case where the server-side filter fails or returns incomplete results
        const apiTaskIds = new Set(apiTasks.map(t => t.id));
        const mergedTasks = [...apiTasks];

        // Preserve any locally-created/updated tasks that the API didn't return
        for (const [taskId, task] of state.tasks.all) {
            if (!apiTaskIds.has(taskId)) {
                // Check if this task belongs to the current project
                const taskProjectIds = task.fields?.ProjectId;
                const belongsToProject = Array.isArray(taskProjectIds) && taskProjectIds.includes(currentProjectId);
                if (belongsToProject) {
                    mergedTasks.push(task);
                }
            }
        }

        currentTasks = mergedTasks;
        updateTasksState(currentProjectId, mergedTasks);

        // Re-render just the task list container
        const listContainer = document.getElementById('task-list-container');
        if (listContainer) {
            listContainer.innerHTML = renderTaskList(mergedTasks);
            // Reinitialize drag-and-drop
            initializeSortable();
        }
    } catch (error) {
        console.error('Error refreshing task list:', error);
    }
}

/**
 * Retry loading tasks (for error state)
 */
export async function retry() {
    console.log('[TaskManager DEBUG] retry() called');
    const container = document.querySelector('.task-manager')?.parentElement;
    console.log('[TaskManager DEBUG] retry container:', container?.id, 'currentProjectId:', currentProjectId);
    if (container && currentProjectId) {
        await initTaskManager(container.id, currentProjectId);
    } else {
        console.error('[TaskManager DEBUG] retry failed - container or projectId missing');
    }
}

/**
 * Get the current project ID
 * @returns {string|null} - Current project ID or null
 */
export function getCurrentProjectId() {
    return currentProjectId;
}

/**
 * Get the current tasks
 * @returns {Array} - Current tasks array
 */
export function getCurrentTasks() {
    return currentTasks;
}

// =============================================================================
// DRAG-AND-DROP FUNCTIONALITY (SortableJS)
// =============================================================================

/**
 * Initialize SortableJS on task list groups
 * Enables drag-and-drop reordering within and between groups
 */
function initializeSortable() {
    // Check if Sortable is available (loaded globally via CDN)
    if (typeof Sortable === 'undefined') {
        log('TaskManager', 'SortableJS not available - drag-and-drop disabled');
        return;
    }

    const sortableLists = document.querySelectorAll('.task-sortable');

    sortableLists.forEach(list => {
        const statusGroup = list.dataset.status; // 'active' or 'completed'

        const instance = new Sortable(list, {
            group: 'tasks', // Enable cross-group dragging
            animation: 150,
            ghostClass: 'task-sortable-ghost',
            chosenClass: 'task-sortable-chosen',
            dragClass: 'task-sortable-drag',
            handle: '.task-card-drag-handle', // Only drag via handle
            forceFallback: false,
            fallbackOnBody: true,
            swapThreshold: 0.65,

            // Called when dragging ends
            onEnd: async (evt) => {
                await handleDragEnd(evt, statusGroup);
            }
        });

        sortableInstances.push(instance);
    });

    log('TaskManager', `Initialized ${sortableInstances.length} Sortable instances`);
}

/**
 * Cleanup SortableJS instances
 */
function cleanupSortables() {
    sortableInstances.forEach(instance => {
        if (instance && typeof instance.destroy === 'function') {
            instance.destroy();
        }
    });
    sortableInstances = [];
}

/**
 * Handle drag end event - update order and status in API
 * @param {Object} evt - SortableJS event object
 * @param {string} originalStatusGroup - The original status group ('active' or 'completed')
 */
async function handleDragEnd(evt, originalStatusGroup) {
    const taskId = evt.item.dataset.taskId;
    const newIndex = evt.newIndex;
    const fromList = evt.from;
    const toList = evt.to;
    const targetStatusGroup = toList.dataset.status;

    log('TaskManager', `Task ${taskId} moved to index ${newIndex} in ${targetStatusGroup} group`);

    // Store the original DOM state for potential revert
    const originalHTML = evt.from.innerHTML;
    const toOriginalHTML = evt.to.innerHTML;

    // Determine if status needs to change
    const movedToCompleted = targetStatusGroup === 'completed' && originalStatusGroup !== 'completed';
    const movedFromCompleted = targetStatusGroup === 'active' && originalStatusGroup === 'completed';

    try {
        // Prepare task orders for all tasks in the target list
        const taskCards = toList.querySelectorAll('.task-card');
        const taskOrders = [];

        taskCards.forEach((card, index) => {
            taskOrders.push({
                taskId: card.dataset.taskId,
                order: index + 1
            });
        });

        // If task moved between groups, also update orders in the source list
        if (fromList !== toList) {
            const fromTaskCards = fromList.querySelectorAll('.task-card');
            fromTaskCards.forEach((card, index) => {
                // Only add if not already in taskOrders
                if (!taskOrders.find(t => t.taskId === card.dataset.taskId)) {
                    taskOrders.push({
                        taskId: card.dataset.taskId,
                        order: index + 1
                    });
                }
            });
        }

        // Determine new status based on target group
        let newStatus = null;
        if (movedToCompleted) {
            newStatus = api.TASK_STATUS.COMPLETED;
        } else if (movedFromCompleted) {
            newStatus = api.TASK_STATUS.PENDING;
        }

        // If status changed, update it first
        if (newStatus) {
            const updatedTask = await api.updateTask(taskId, { Status: newStatus });
            if (updatedTask) {
                state.tasks.all.set(taskId, updatedTask);
                showToast(newStatus === api.TASK_STATUS.COMPLETED ? 'Task completed!' : 'Task reopened', 2000);
            }
        }

        // Update orders in background (non-blocking for UI responsiveness)
        api.updateTaskOrder(taskOrders).then(success => {
            if (success) {
                log('TaskManager', 'Task orders updated successfully');
                // Update local state with new orders
                taskOrders.forEach(({ taskId: tid, order }) => {
                    const task = state.tasks.all.get(tid);
                    if (task) {
                        task.fields.Order = order;
                    }
                });

                // Phase 5: Broadcast the reorder to other collaborators
                broadcastTaskReordered(taskOrders);
            } else {
                console.error('Failed to update task orders');
                showToast('Failed to save task order', 3000);
                // Revert DOM on failure
                revertDragDOM(fromList, toList, originalHTML, toOriginalHTML);
            }
        }).catch(error => {
            console.error('Error updating task orders:', error);
            showToast('Failed to save task order', 3000);
            revertDragDOM(fromList, toList, originalHTML, toOriginalHTML);
        });

    } catch (error) {
        console.error('Error handling drag end:', error);
        showToast('Failed to update task', 3000);
        // Revert DOM on error
        revertDragDOM(fromList, toList, originalHTML, toOriginalHTML);
    }
}

/**
 * Revert DOM to original state after failed drag operation
 * @param {HTMLElement} fromList - Original source list
 * @param {HTMLElement} toList - Original target list
 * @param {string} fromHTML - Original source list HTML
 * @param {string} toHTML - Original target list HTML
 */
function revertDragDOM(fromList, toList, fromHTML, toHTML) {
    if (fromList === toList) {
        fromList.innerHTML = fromHTML;
    } else {
        fromList.innerHTML = fromHTML;
        toList.innerHTML = toHTML;
    }
    // Reinitialize Sortable after revert
    cleanupSortables();
    initializeSortable();
}

// =============================================================================
// END DRAG-AND-DROP FUNCTIONALITY
// =============================================================================

// =============================================================================
// PHASE 5: REAL-TIME UPDATE HANDLERS
// =============================================================================

/**
 * Handle real-time task updates from other collaborators
 * @param {string} action - The action type (created, updated, deleted, reordered)
 * @param {Object} data - The event data
 */
function handleRealtimeTaskUpdate(action, data) {
    log('TaskManager', `Real-time update received: ${action}`, data);

    // Check if we're currently viewing this project
    if (!currentProjectId) return;

    const listContainer = document.getElementById('task-list-container');
    if (!listContainer) return;

    switch (action) {
        case 'created':
            // A new task was created by another user
            if (data && data.id) {
                // Check if task already exists (avoid duplicates)
                if (!currentTasks.find(t => t.id === data.id)) {
                    currentTasks.push(data);
                    // Smooth re-render without full page refresh
                    rerenderTaskListSmooth(listContainer);
                }
            }
            break;

        case 'updated':
            // A task was updated by another user
            if (data && data.id) {
                const taskIndex = currentTasks.findIndex(t => t.id === data.id);
                if (taskIndex >= 0) {
                    const archiveChanged = (currentTasks[taskIndex].fields?.Status === 'archived') !== (data.fields?.Status === 'archived') ||
                        taskPriority(currentTasks[taskIndex]) !== taskPriority(data); // drawn again, badge and all
                    currentTasks[taskIndex] = data;
                    if (archiveChanged) {
                        rerenderTaskListSmooth(listContainer);
                        break;
                    }
                    // Update just the specific task card if possible
                    updateTaskCardInPlace(data.id, data);
                }
            }
            break;

        case 'deleted':
            // A task was deleted by another user
            if (data && data.id) {
                const taskIndex = currentTasks.findIndex(t => t.id === data.id);
                if (taskIndex >= 0) {
                    currentTasks.splice(taskIndex, 1);
                    // Remove the task card with animation
                    removeTaskCardWithAnimation(data.id);
                }
            }
            break;

        case 'reordered':
            // Tasks were reordered by another user
            if (data && Array.isArray(data)) {
                // Update local orders
                data.forEach(({ taskId, order }) => {
                    const task = currentTasks.find(t => t.id === taskId);
                    if (task) {
                        task.fields.Order = order;
                    }
                });
                // Re-render to reflect new order
                rerenderTaskListSmooth(listContainer);
            }
            break;

        default:
            log('TaskManager', `Unknown real-time action: ${action}`);
    }
}

/**
 * Smoothly re-render the task list without jarring layout shifts
 * @param {HTMLElement} container - The task list container
 */
function rerenderTaskListSmooth(container) {
    // Cleanup existing Sortable instances
    cleanupSortables();

    // Add a transition class for smooth update
    container.classList.add('updating');

    // Re-render after a brief delay for animation
    setTimeout(() => {
        container.innerHTML = renderTaskList(currentTasks);
        container.classList.remove('updating');

        // Reinitialize drag-and-drop if user can edit
        const currentRole = state.permissions?.currentRole;
        const isLoading = state.permissions?.isLoading !== false;
        const canEditByRole = api.canEdit(currentRole);
        // Fallback: If permissions weren't loaded (direct URL access), use session.isOwned
        const canEditByOwnership = state.session.isOwned === true;
        const canUserEdit = (!isLoading && canEditByRole) || canEditByOwnership;
        if (canUserEdit) {
            initializeSortable();
        }
    }, 150);
}

/**
 * Update a single task card in place without full re-render
 * @param {string} taskId - The task ID to update
 * @param {Object} task - The updated task data
 */
function updateTaskCardInPlace(taskId, task) {
    const taskCard = document.querySelector(`.task-card[data-task-id="${taskId}"]`);
    if (!taskCard) {
        // Card not found, do a full re-render
        const listContainer = document.getElementById('task-list-container');
        if (listContainer) {
            rerenderTaskListSmooth(listContainer);
        }
        return;
    }

    // Update task name
    const nameEl = taskCard.querySelector('.task-name');
    if (nameEl) {
        nameEl.textContent = task.fields?.Name || 'Untitled Task';
        nameEl.classList.toggle('task-name-completed', task.fields?.Status === api.TASK_STATUS.COMPLETED);
    }

    // Update status badge
    const statusBadge = taskCard.querySelector('.task-status-badge');
    if (statusBadge) {
        statusBadge.className = `task-status-badge ${getStatusBadgeClass(task.fields?.Status)}`;
        statusBadge.textContent = getStatusLabel(task.fields?.Status);
    }

    // Update checkbox
    const checkbox = taskCard.querySelector('.task-complete-checkbox');
    if (checkbox) {
        checkbox.checked = task.fields?.Status === api.TASK_STATUS.COMPLETED;
    }

    // Update completed state on card
    taskCard.classList.toggle('task-completed', task.fields?.Status === api.TASK_STATUS.COMPLETED);

    // Add a brief highlight animation
    taskCard.classList.add('realtime-updated');
    setTimeout(() => {
        taskCard.classList.remove('realtime-updated');
    }, 2000);
}

/**
 * Remove a task card with a fade-out animation
 * @param {string} taskId - The task ID to remove
 */
function removeTaskCardWithAnimation(taskId) {
    const taskCard = document.querySelector(`.task-card[data-task-id="${taskId}"]`);
    if (taskCard) {
        taskCard.classList.add('removing');
        setTimeout(() => {
            taskCard.remove();

            // Check if the group is now empty
            const groups = document.querySelectorAll('.task-group-list');
            groups.forEach(group => {
                if (group.children.length === 0) {
                    // Re-render to show empty state if needed
                    const listContainer = document.getElementById('task-list-container');
                    if (listContainer && currentTasks.length === 0) {
                        listContainer.innerHTML = renderTaskList([]);
                    }
                }
            });
        }, 300);
    }
}

// =============================================================================
// END REAL-TIME UPDATE HANDLERS
// =============================================================================

// Expose retry function globally for error state button
window.taskManager = { retry };
