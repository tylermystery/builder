// The words for how far along something is, the same for tasks, items, the date and description, and RSVPs:
// To do, In progress, Done, and Needs attention. Only what is shown: the saved values are older and stay as they are.
export const TO_DO = 'To do';
export const IN_PROGRESS = 'In progress';
export const DONE = 'Done';
export const NEEDS_ATTENTION = 'Needs attention';

/** A task's own status, by its saved value. */
export const TASK_WORDS = { pending: TO_DO, in_progress: IN_PROGRESS, blocked: NEEDS_ATTENTION, completed: DONE };

// What a host says about a piece of the plan.
export const ELEMENT_TASK_STATUS = {
    NONE: 'none',
    GTG: 'gtg',
    NO_ACTION: 'no-action', // from before there was one set of words; it counts, and reads, as done
    CHECK: 'check',
    NEEDS_ATTENTION: 'needs-attention'
};

export const TASK_STATUS_CONFIG = {
    [ELEMENT_TASK_STATUS.NONE]: { label: TO_DO, icon: '○', className: 'task-status-none' },
    [ELEMENT_TASK_STATUS.CHECK]: { label: IN_PROGRESS, icon: '…', className: 'task-status-check' },
    [ELEMENT_TASK_STATUS.GTG]: { label: DONE, icon: '✓', className: 'task-status-gtg' },
    [ELEMENT_TASK_STATUS.NO_ACTION]: { label: DONE, icon: '✓', className: 'task-status-gtg' },
    [ELEMENT_TASK_STATUS.NEEDS_ATTENTION]: { label: NEEDS_ATTENTION, icon: '!', className: 'task-status-attention' }
};

/** What can be chosen, as [saved value, how it looks]. */
export const STATUS_CHOICES = Object.entries(TASK_STATUS_CONFIG).filter(([value]) => value !== ELEMENT_TASK_STATUS.NO_ACTION);
/** Whether a choice is the one that is saved. */
export const isChosen = (value, saved) => value === (saved === ELEMENT_TASK_STATUS.NO_ACTION ? ELEMENT_TASK_STATUS.GTG : saved);
