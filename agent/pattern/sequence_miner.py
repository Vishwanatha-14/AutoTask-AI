import logging
from typing import List, Dict, Any, Tuple
from collections import defaultdict
from agent.memory.models import SemanticEvent, Workflow, WorkflowStep

logger = logging.getLogger("agent.pattern.sequence_miner")

class RawSequencePattern:
    def __init__(self, sequence_key: Tuple[str, ...], events: List[Dict[str, Any]], count: int):
        self.sequence_key = sequence_key
        self.events = events
        self.count = count

class SequenceMiner:
    """Mines repeating sequences of UI interaction events to discover latent desktop workflows."""
    
    @staticmethod
    def mine_patterns(events: List[Dict[str, Any]], min_length: int = 2, max_length: int = 6, min_support: int = 2) -> List[RawSequencePattern]:
        """Detects n-gram repeating action sequences from semantic event history."""
        if len(events) < min_length:
            return []

        # 1. Create event signature list (App + Action + Target)
        signatures = []
        for evt in events:
            sig = (
                evt.get("application", "").lower(),
                evt.get("action_type", "").upper(),
                (evt.get("element_name") or "").lower()
            )
            signatures.append((sig, evt))

        # 2. Count sequence n-grams
        ngram_counts = defaultdict(int)
        ngram_examples = {}

        n_items = len(signatures)
        for length in range(min_length, min(max_length + 1, n_items + 1)):
            for i in range(n_items - length + 1):
                window = signatures[i : i + length]
                seq_key = tuple(item[0] for item in window)
                ngram_counts[seq_key] += 1
                if seq_key not in ngram_examples:
                    ngram_examples[seq_key] = [item[1] for item in window]

        # 3. Filter by minimum support
        patterns = []
        for seq_key, count in ngram_counts.items():
            if count >= min_support:
                patterns.append(RawSequencePattern(
                    sequence_key=seq_key,
                    events=ngram_examples[seq_key],
                    count=count
                ))

        # Sort by count and length descending
        patterns.sort(key=lambda p: (p.count, len(p.sequence_key)), reverse=True)
        return patterns
