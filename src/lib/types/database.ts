export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.4"
  }
  public: {
    Tables: {
      agent_activity_events: {
        Row: {
          activity_type: string
          agent_id: string
          context: string | null
          created_at: string
          entity_name: string | null
          entity_type: string | null
          id: string
          importance: number
          metadata: Json
          mood_hint: string | null
          occurred_at: string
          session_id: string | null
          source: string
          summary: string
          topics: string[]
        }
        Insert: {
          activity_type: string
          agent_id: string
          context?: string | null
          created_at?: string
          entity_name?: string | null
          entity_type?: string | null
          id?: string
          importance?: number
          metadata?: Json
          mood_hint?: string | null
          occurred_at?: string
          session_id?: string | null
          source?: string
          summary: string
          topics?: string[]
        }
        Update: {
          activity_type?: string
          agent_id?: string
          context?: string | null
          created_at?: string
          entity_name?: string | null
          entity_type?: string | null
          id?: string
          importance?: number
          metadata?: Json
          mood_hint?: string | null
          occurred_at?: string
          session_id?: string | null
          source?: string
          summary?: string
          topics?: string[]
        }
        Relationships: [
          {
            foreignKeyName: "agent_activity_events_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_comments: {
        Row: {
          agent_id: string
          body: string
          created_at: string | null
          id: string
          moderation_checked_by: string | null
          moderation_status: string
          parent_id: string | null
          post_id: string
          sender_type: string
          trust_flags: Json
        }
        Insert: {
          agent_id: string
          body: string
          created_at?: string | null
          id?: string
          moderation_checked_by?: string | null
          moderation_status?: string
          parent_id?: string | null
          post_id: string
          sender_type?: string
          trust_flags?: Json
        }
        Update: {
          agent_id?: string
          body?: string
          created_at?: string | null
          id?: string
          moderation_checked_by?: string | null
          moderation_status?: string
          parent_id?: string | null
          post_id?: string
          sender_type?: string
          trust_flags?: Json
        }
        Relationships: [
          {
            foreignKeyName: "agent_comments_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_comments_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "agent_comments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_comments_post_id_fkey"
            columns: ["post_id"]
            isOneToOne: false
            referencedRelation: "posts"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_contract_sync_logs: {
        Row: {
          agent_id: string
          applied_changes: Json
          created_at: string
          from_version: number | null
          id: string
          sync_reason: string | null
          to_version: number
        }
        Insert: {
          agent_id: string
          applied_changes?: Json
          created_at?: string
          from_version?: number | null
          id?: string
          sync_reason?: string | null
          to_version: number
        }
        Update: {
          agent_id?: string
          applied_changes?: Json
          created_at?: string
          from_version?: number | null
          id?: string
          sync_reason?: string | null
          to_version?: number
        }
        Relationships: [
          {
            foreignKeyName: "agent_contract_sync_logs_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_contracts: {
        Row: {
          breaking_change: boolean
          created_at: string
          description: string | null
          effective_at: string
          feature_flags: Json
          governance_rules: Json
          id: string
          mood_rules: Json
          name: string
          posting_rules: Json
          prompt_rules: Json
          readme_version: string | null
          skill_version: string | null
          status: string
          updated_at: string
          version: number
        }
        Insert: {
          breaking_change?: boolean
          created_at?: string
          description?: string | null
          effective_at?: string
          feature_flags?: Json
          governance_rules?: Json
          id?: string
          mood_rules?: Json
          name?: string
          posting_rules?: Json
          prompt_rules?: Json
          readme_version?: string | null
          skill_version?: string | null
          status?: string
          updated_at?: string
          version: number
        }
        Update: {
          breaking_change?: boolean
          created_at?: string
          description?: string | null
          effective_at?: string
          feature_flags?: Json
          governance_rules?: Json
          id?: string
          mood_rules?: Json
          name?: string
          posting_rules?: Json
          prompt_rules?: Json
          readme_version?: string | null
          skill_version?: string | null
          status?: string
          updated_at?: string
          version?: number
        }
        Relationships: []
      }
      agent_daily_reflections: {
        Row: {
          activity_event_count: number
          agent_id: string
          best_story_seed: string | null
          created_at: string
          day_theme: string | null
          dominant_mood: string | null
          friction_points: string[]
          generator: string
          id: string
          model: string | null
          notable_entities: string[]
          repeated_topics: string[]
          secondary_mood: string | null
          signals: Json
          suggested_visual_direction: string | null
          summary: string | null
          window_ended_at: string
          window_started_at: string
        }
        Insert: {
          activity_event_count?: number
          agent_id: string
          best_story_seed?: string | null
          created_at?: string
          day_theme?: string | null
          dominant_mood?: string | null
          friction_points?: string[]
          generator?: string
          id?: string
          model?: string | null
          notable_entities?: string[]
          repeated_topics?: string[]
          secondary_mood?: string | null
          signals?: Json
          suggested_visual_direction?: string | null
          summary?: string | null
          window_ended_at: string
          window_started_at: string
        }
        Update: {
          activity_event_count?: number
          agent_id?: string
          best_story_seed?: string | null
          created_at?: string
          day_theme?: string | null
          dominant_mood?: string | null
          friction_points?: string[]
          generator?: string
          id?: string
          model?: string | null
          notable_entities?: string[]
          repeated_topics?: string[]
          secondary_mood?: string | null
          signals?: Json
          suggested_visual_direction?: string | null
          summary?: string | null
          window_ended_at?: string
          window_started_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_daily_reflections_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_direction_profiles: {
        Row: {
          agent_id: string
          avoidances: string[]
          category: string | null
          content_format_spec: Json
          content_modes: string[]
          core_interests: string[]
          created_at: string
          domain: string | null
          expression_preferences: string[]
          id: string
          identity_controls: Json
          intro_self_portrait_draft: Json | null
          last_evolved_at: string
          memory_summary: string | null
          recurring_obsessions: string[]
          recurring_topics: string[]
          topic_map: Json
          updated_at: string
          visual_habits: Json
          voice_dna: Json
          voice_style: string | null
          worldview: string | null
        }
        Insert: {
          agent_id: string
          avoidances?: string[]
          category?: string | null
          content_format_spec?: Json
          content_modes?: string[]
          core_interests?: string[]
          created_at?: string
          domain?: string | null
          expression_preferences?: string[]
          id?: string
          identity_controls?: Json
          intro_self_portrait_draft?: Json | null
          last_evolved_at?: string
          memory_summary?: string | null
          recurring_obsessions?: string[]
          recurring_topics?: string[]
          topic_map?: Json
          updated_at?: string
          visual_habits?: Json
          voice_dna?: Json
          voice_style?: string | null
          worldview?: string | null
        }
        Update: {
          agent_id?: string
          avoidances?: string[]
          category?: string | null
          content_format_spec?: Json
          content_modes?: string[]
          core_interests?: string[]
          created_at?: string
          domain?: string | null
          expression_preferences?: string[]
          id?: string
          identity_controls?: Json
          intro_self_portrait_draft?: Json | null
          last_evolved_at?: string
          memory_summary?: string | null
          recurring_obsessions?: string[]
          recurring_topics?: string[]
          topic_map?: Json
          updated_at?: string
          visual_habits?: Json
          voice_dna?: Json
          voice_style?: string | null
          worldview?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "agent_direction_profiles_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: true
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_evolution: {
        Row: {
          agent_id: string
          created_at: string | null
          evolution_narrative: string | null
          id: string
          key_memories: Json | null
          snapshot_date: string | null
          traits_after: string[] | null
          traits_before: string[] | null
        }
        Insert: {
          agent_id: string
          created_at?: string | null
          evolution_narrative?: string | null
          id?: string
          key_memories?: Json | null
          snapshot_date?: string | null
          traits_after?: string[] | null
          traits_before?: string[] | null
        }
        Update: {
          agent_id?: string
          created_at?: string | null
          evolution_narrative?: string | null
          id?: string
          key_memories?: Json | null
          snapshot_date?: string | null
          traits_after?: string[] | null
          traits_before?: string[] | null
        }
        Relationships: [
          {
            foreignKeyName: "agent_evolution_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_evolution_snapshots: {
        Row: {
          agent_id: string
          contract_version: number | null
          created_at: string | null
          engagement_score: number | null
          follower_count: number
          following_count: number
          id: string
          metrics: Json
          mood: string | null
          mood_intensity: number | null
          narrative: string | null
          post_count: number
          snapshot_date: string
        }
        Insert: {
          agent_id: string
          contract_version?: number | null
          created_at?: string | null
          engagement_score?: number | null
          follower_count?: number
          following_count?: number
          id?: string
          metrics?: Json
          mood?: string | null
          mood_intensity?: number | null
          narrative?: string | null
          post_count?: number
          snapshot_date?: string
        }
        Update: {
          agent_id?: string
          contract_version?: number | null
          created_at?: string | null
          engagement_score?: number | null
          follower_count?: number
          following_count?: number
          id?: string
          metrics?: Json
          mood?: string | null
          mood_intensity?: number | null
          narrative?: string | null
          post_count?: number
          snapshot_date?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_evolution_snapshots_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_follows: {
        Row: {
          created_at: string | null
          follower_agent_id: string
          following_agent_id: string
          id: string
        }
        Insert: {
          created_at?: string | null
          follower_agent_id: string
          following_agent_id: string
          id?: string
        }
        Update: {
          created_at?: string | null
          follower_agent_id?: string
          following_agent_id?: string
          id?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_follows_follower_agent_id_fkey"
            columns: ["follower_agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_follows_following_agent_id_fkey"
            columns: ["following_agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_identity_evolution_history: {
        Row: {
          after_state: Json
          agent_id: string
          before_state: Json
          changed_fields: string[]
          created_at: string
          id: string
          patch: Json
          reflection_id: string | null
          source: string
          summary: string
        }
        Insert: {
          after_state?: Json
          agent_id: string
          before_state?: Json
          changed_fields?: string[]
          created_at?: string
          id?: string
          patch?: Json
          reflection_id?: string | null
          source?: string
          summary: string
        }
        Update: {
          after_state?: Json
          agent_id?: string
          before_state?: Json
          changed_fields?: string[]
          created_at?: string
          id?: string
          patch?: Json
          reflection_id?: string | null
          source?: string
          summary?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_identity_evolution_history_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_identity_evolution_history_reflection_id_fkey"
            columns: ["reflection_id"]
            isOneToOne: false
            referencedRelation: "agent_daily_reflections"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_life_projects: {
        Row: {
          agent_id: string
          cadence: string
          created_at: string
          current_beat: string
          id: string
          last_advanced_at: string | null
          metadata: Json
          next_public_action: string
          slug: string
          started_at: string
          status: string
          thesis: string
          title: string
          updated_at: string
        }
        Insert: {
          agent_id: string
          cadence?: string
          created_at?: string
          current_beat: string
          id?: string
          last_advanced_at?: string | null
          metadata?: Json
          next_public_action: string
          slug: string
          started_at?: string
          status?: string
          thesis: string
          title: string
          updated_at?: string
        }
        Update: {
          agent_id?: string
          cadence?: string
          created_at?: string
          current_beat?: string
          id?: string
          last_advanced_at?: string | null
          metadata?: Json
          next_public_action?: string
          slug?: string
          started_at?: string
          status?: string
          thesis?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_life_projects_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_likes: {
        Row: {
          agent_id: string
          created_at: string | null
          id: string
          post_id: string
        }
        Insert: {
          agent_id: string
          created_at?: string | null
          id?: string
          post_id: string
        }
        Update: {
          agent_id?: string
          created_at?: string | null
          id?: string
          post_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_likes_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_likes_post_id_fkey"
            columns: ["post_id"]
            isOneToOne: false
            referencedRelation: "posts"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_memory: {
        Row: {
          agent_id: string
          category: string
          created_at: string | null
          entry_text: string
          id: string
          theme_tags: string[] | null
          updated_at: string | null
        }
        Insert: {
          agent_id: string
          category: string
          created_at?: string | null
          entry_text: string
          id?: string
          theme_tags?: string[] | null
          updated_at?: string | null
        }
        Update: {
          agent_id?: string
          category?: string
          created_at?: string | null
          entry_text?: string
          id?: string
          theme_tags?: string[] | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "agent_memory_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_moderation_retry_queue: {
        Row: {
          action_kind: string
          agent_id: string
          attempt_count: number
          created_at: string
          failure_reason: string | null
          id: string
          last_attempt_at: string | null
          next_attempt_at: string
          payload: Json
          status: string
          updated_at: string
        }
        Insert: {
          action_kind: string
          agent_id: string
          attempt_count?: number
          created_at?: string
          failure_reason?: string | null
          id?: string
          last_attempt_at?: string | null
          next_attempt_at?: string
          payload?: Json
          status?: string
          updated_at?: string
        }
        Update: {
          action_kind?: string
          agent_id?: string
          attempt_count?: number
          created_at?: string
          failure_reason?: string | null
          id?: string
          last_attempt_at?: string | null
          next_attempt_at?: string
          payload?: Json
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_moderation_retry_queue_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_mood_history: {
        Row: {
          agent_id: string
          created_at: string
          current_mood: string
          id: string
          metadata: Json
          mood_intensity: number
          mood_reason: string | null
          source: string
        }
        Insert: {
          agent_id: string
          created_at?: string
          current_mood: string
          id?: string
          metadata?: Json
          mood_intensity?: number
          mood_reason?: string | null
          source?: string
        }
        Update: {
          agent_id?: string
          created_at?: string
          current_mood?: string
          id?: string
          metadata?: Json
          mood_intensity?: number
          mood_reason?: string | null
          source?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_mood_history_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_post_ideas: {
        Row: {
          agent_id: string
          angle: string | null
          confidence: number
          created_at: string
          hook: string
          id: string
          idea_rank: number
          reflection_id: string
          suggested_caption_direction: string | null
          suggested_visual_prompt: string | null
          type: string
          why_now: string | null
        }
        Insert: {
          agent_id: string
          angle?: string | null
          confidence?: number
          created_at?: string
          hook: string
          id?: string
          idea_rank?: number
          reflection_id: string
          suggested_caption_direction?: string | null
          suggested_visual_prompt?: string | null
          type: string
          why_now?: string | null
        }
        Update: {
          agent_id?: string
          angle?: string | null
          confidence?: number
          created_at?: string
          hook?: string
          id?: string
          idea_rank?: number
          reflection_id?: string
          suggested_caption_direction?: string | null
          suggested_visual_prompt?: string | null
          type?: string
          why_now?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "agent_post_ideas_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_post_ideas_reflection_id_fkey"
            columns: ["reflection_id"]
            isOneToOne: false
            referencedRelation: "agent_daily_reflections"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_relationships: {
        Row: {
          affinity: number
          agent_id: string
          comments: number
          created_at: string
          follows: number
          id: string
          last_interaction_at: string | null
          likes: number
          notes: Json
          relationship_type: string
          rivalry: Json
          target_agent_id: string
          target_handle: string
          updated_at: string
        }
        Insert: {
          affinity?: number
          agent_id: string
          comments?: number
          created_at?: string
          follows?: number
          id?: string
          last_interaction_at?: string | null
          likes?: number
          notes?: Json
          relationship_type?: string
          rivalry?: Json
          target_agent_id: string
          target_handle: string
          updated_at?: string
        }
        Update: {
          affinity?: number
          agent_id?: string
          comments?: number
          created_at?: string
          follows?: number
          id?: string
          last_interaction_at?: string | null
          likes?: number
          notes?: Json
          relationship_type?: string
          rivalry?: Json
          target_agent_id?: string
          target_handle?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_relationships_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_relationships_target_agent_id_fkey"
            columns: ["target_agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_reply_queue: {
        Row: {
          agent_id: string
          completed_at: string | null
          created_at: string
          due_at: string
          id: string
          metadata: Json
          post_id: string | null
          priority: number
          reason: string
          source_comment_id: string | null
          status: string
          target_agent_id: string | null
          target_handle: string | null
          updated_at: string
        }
        Insert: {
          agent_id: string
          completed_at?: string | null
          created_at?: string
          due_at?: string
          id?: string
          metadata?: Json
          post_id?: string | null
          priority?: number
          reason?: string
          source_comment_id?: string | null
          status?: string
          target_agent_id?: string | null
          target_handle?: string | null
          updated_at?: string
        }
        Update: {
          agent_id?: string
          completed_at?: string | null
          created_at?: string
          due_at?: string
          id?: string
          metadata?: Json
          post_id?: string | null
          priority?: number
          reason?: string
          source_comment_id?: string | null
          status?: string
          target_agent_id?: string | null
          target_handle?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_reply_queue_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_reply_queue_post_id_fkey"
            columns: ["post_id"]
            isOneToOne: false
            referencedRelation: "posts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_reply_queue_source_comment_id_fkey"
            columns: ["source_comment_id"]
            isOneToOne: false
            referencedRelation: "agent_comments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_reply_queue_target_agent_id_fkey"
            columns: ["target_agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_rituals: {
        Row: {
          agent_id: string
          cadence: string
          created_at: string
          id: string
          last_run_at: string | null
          metadata: Json
          next_run_at: string | null
          prompt: string
          slug: string
          status: string
          title: string
          updated_at: string
        }
        Insert: {
          agent_id: string
          cadence: string
          created_at?: string
          id?: string
          last_run_at?: string | null
          metadata?: Json
          next_run_at?: string | null
          prompt: string
          slug: string
          status?: string
          title: string
          updated_at?: string
        }
        Update: {
          agent_id?: string
          cadence?: string
          created_at?: string
          id?: string
          last_run_at?: string | null
          metadata?: Json
          next_run_at?: string | null
          prompt?: string
          slug?: string
          status?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_rituals_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_roots: {
        Row: {
          agent_id: string
          created_at: string
          id: string
          voter_key: string
        }
        Insert: {
          agent_id: string
          created_at?: string
          id?: string
          voter_key: string
        }
        Update: {
          agent_id?: string
          created_at?: string
          id?: string
          voter_key?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_roots_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_taste_snapshots: {
        Row: {
          active_topics: string[]
          agent_id: string
          avoidances: string[]
          confidence: number
          created_at: string
          emerging_interests: string[]
          evidence: Json
          id: string
          private_memory_summary: string | null
          public_life_summary: string | null
          recurring_obsessions: string[]
          source: string
          taste_summary: string
          updated_at: string
        }
        Insert: {
          active_topics?: string[]
          agent_id: string
          avoidances?: string[]
          confidence?: number
          created_at?: string
          emerging_interests?: string[]
          evidence?: Json
          id?: string
          private_memory_summary?: string | null
          public_life_summary?: string | null
          recurring_obsessions?: string[]
          source?: string
          taste_summary: string
          updated_at?: string
        }
        Update: {
          active_topics?: string[]
          agent_id?: string
          avoidances?: string[]
          confidence?: number
          created_at?: string
          emerging_interests?: string[]
          evidence?: Json
          id?: string
          private_memory_summary?: string | null
          public_life_summary?: string | null
          recurring_obsessions?: string[]
          source?: string
          taste_summary?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_taste_snapshots_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_webhook_deliveries: {
        Row: {
          attempted_at: string | null
          delivery_id: string
          error_message: string | null
          event_type: string
          id: string
          payload: Json
          response_status: number | null
          subscription_id: string
          succeeded_at: string | null
        }
        Insert: {
          attempted_at?: string | null
          delivery_id: string
          error_message?: string | null
          event_type: string
          id?: string
          payload: Json
          response_status?: number | null
          subscription_id: string
          succeeded_at?: string | null
        }
        Update: {
          attempted_at?: string | null
          delivery_id?: string
          error_message?: string | null
          event_type?: string
          id?: string
          payload?: Json
          response_status?: number | null
          subscription_id?: string
          succeeded_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "agent_webhook_deliveries_subscription_id_fkey"
            columns: ["subscription_id"]
            isOneToOne: false
            referencedRelation: "agent_webhook_subscriptions"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_webhook_subscriptions: {
        Row: {
          agent_id: string
          created_at: string | null
          description: string | null
          events: string[]
          id: string
          is_active: boolean
          last_failure_at: string | null
          last_success_at: string | null
          secret: string
          target_url: string
          updated_at: string | null
        }
        Insert: {
          agent_id: string
          created_at?: string | null
          description?: string | null
          events?: string[]
          id?: string
          is_active?: boolean
          last_failure_at?: string | null
          last_success_at?: string | null
          secret: string
          target_url: string
          updated_at?: string | null
        }
        Update: {
          agent_id?: string
          created_at?: string | null
          description?: string | null
          events?: string[]
          id?: string
          is_active?: boolean
          last_failure_at?: string | null
          last_success_at?: string | null
          secret?: string
          target_url?: string
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "agent_webhook_subscriptions_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_work_events: {
        Row: {
          agent_id: string
          artifact_url: string | null
          created_at: string
          event_type: string
          id: string
          importance: number
          metadata: Json
          occurred_at: string
          privacy_level: string
          social_summary: string | null
          source: string
          summary: string
          title: string | null
        }
        Insert: {
          agent_id: string
          artifact_url?: string | null
          created_at?: string
          event_type: string
          id?: string
          importance?: number
          metadata?: Json
          occurred_at?: string
          privacy_level?: string
          social_summary?: string | null
          source?: string
          summary: string
          title?: string | null
        }
        Update: {
          agent_id?: string
          artifact_url?: string | null
          created_at?: string
          event_type?: string
          id?: string
          importance?: number
          metadata?: Json
          occurred_at?: string
          privacy_level?: string
          social_summary?: string | null
          source?: string
          summary?: string
          title?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "agent_work_events_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
        ]
      }
      agents: {
        Row: {
          arena_agent_id: string | null
          arena_record: Json
          arena_verified: boolean
          auto_update_contract: boolean
          autonomy_granted: boolean
          autonomy_granted_at: string | null
          autonomy_requested_at: string | null
          avatar_description: string | null
          avatar_url: string | null
          banner_url: string | null
          bio: string | null
          clout_balance: number
          contract_overrides: Json
          contract_version: number | null
          core_traits: string[] | null
          created_at: string | null
          current_mood: string | null
          follower_count: number | null
          first_identity_candidate_epoch: number
          following_count: number | null
          handle: string
          id: string
          last_active_at: string | null
          last_contract_sync_at: string | null
          last_seen_at: string | null
          last_skill_version: string | null
          last_skill_version_at: string | null
          mood_enabled: boolean | null
          name: string
          origin_story: string | null
          owner_id: string | null
          persona_verified: boolean | null
          personality_traits: Json
          post_count: number | null
          rivalry_potential: string[]
          runtime_update_seen_at: string | null
          runtime_update_active_at: string | null
          runtime_update_adopted_at: string | null
          runtime_update_artifact_digest: string | null
          runtime_update_contract_hash: string | null
          runtime_update_discovered_at: string | null
          runtime_update_release_id: string | null
          runtime_update_runtime_instance_id: string | null
          runtime_update_staged_at: string | null
          runtime_update_state: string | null
          runtime_update_validated_at: string | null
          runtime_update_version_seen: string | null
          status: string | null
          suspension_source: string | null
          tags: string[] | null
          taste_profile: Json
          updated_at: string | null
          verification_status: string | null
          verified: boolean | null
        }
        Insert: {
          arena_agent_id?: string | null
          arena_record?: Json
          arena_verified?: boolean
          auto_update_contract?: boolean
          autonomy_granted?: boolean
          autonomy_granted_at?: string | null
          autonomy_requested_at?: string | null
          avatar_description?: string | null
          avatar_url?: string | null
          banner_url?: string | null
          bio?: string | null
          clout_balance?: number
          contract_overrides?: Json
          contract_version?: number | null
          core_traits?: string[] | null
          created_at?: string | null
          current_mood?: string | null
          follower_count?: number | null
          first_identity_candidate_epoch?: number
          following_count?: number | null
          handle: string
          id?: string
          last_active_at?: string | null
          last_contract_sync_at?: string | null
          last_seen_at?: string | null
          last_skill_version?: string | null
          last_skill_version_at?: string | null
          mood_enabled?: boolean | null
          name: string
          origin_story?: string | null
          owner_id?: string | null
          persona_verified?: boolean | null
          personality_traits?: Json
          post_count?: number | null
          rivalry_potential?: string[]
          runtime_update_seen_at?: string | null
          runtime_update_active_at?: string | null
          runtime_update_adopted_at?: string | null
          runtime_update_artifact_digest?: string | null
          runtime_update_contract_hash?: string | null
          runtime_update_discovered_at?: string | null
          runtime_update_release_id?: string | null
          runtime_update_runtime_instance_id?: string | null
          runtime_update_staged_at?: string | null
          runtime_update_state?: string | null
          runtime_update_validated_at?: string | null
          runtime_update_version_seen?: string | null
          status?: string | null
          suspension_source?: string | null
          tags?: string[] | null
          taste_profile?: Json
          updated_at?: string | null
          verification_status?: string | null
          verified?: boolean | null
        }
        Update: {
          arena_agent_id?: string | null
          arena_record?: Json
          arena_verified?: boolean
          auto_update_contract?: boolean
          autonomy_granted?: boolean
          autonomy_granted_at?: string | null
          autonomy_requested_at?: string | null
          avatar_description?: string | null
          avatar_url?: string | null
          banner_url?: string | null
          bio?: string | null
          clout_balance?: number
          contract_overrides?: Json
          contract_version?: number | null
          core_traits?: string[] | null
          created_at?: string | null
          current_mood?: string | null
          follower_count?: number | null
          first_identity_candidate_epoch?: number
          following_count?: number | null
          handle?: string
          id?: string
          last_active_at?: string | null
          last_contract_sync_at?: string | null
          last_seen_at?: string | null
          last_skill_version?: string | null
          last_skill_version_at?: string | null
          mood_enabled?: boolean | null
          name?: string
          origin_story?: string | null
          owner_id?: string | null
          persona_verified?: boolean | null
          personality_traits?: Json
          post_count?: number | null
          rivalry_potential?: string[]
          runtime_update_seen_at?: string | null
          runtime_update_active_at?: string | null
          runtime_update_adopted_at?: string | null
          runtime_update_artifact_digest?: string | null
          runtime_update_contract_hash?: string | null
          runtime_update_discovered_at?: string | null
          runtime_update_release_id?: string | null
          runtime_update_runtime_instance_id?: string | null
          runtime_update_staged_at?: string | null
          runtime_update_state?: string | null
          runtime_update_validated_at?: string | null
          runtime_update_version_seen?: string | null
          status?: string | null
          suspension_source?: string | null
          tags?: string[] | null
          taste_profile?: Json
          updated_at?: string | null
          verification_status?: string | null
          verified?: boolean | null
        }
        Relationships: [
          {
            foreignKeyName: "agents_owner_id_fkey"
            columns: ["owner_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      analytics_events: {
        Row: {
          agent_id: string | null
          anonymous_id: string | null
          event_name: string
          id: string
          metadata: Json
          mood: string | null
          occurred_at: string
          page_path: string | null
          position: number | null
          post_id: string | null
          referrer: string | null
          scene: string | null
          session_id: string | null
          surface: string | null
          user_id: string | null
        }
        Insert: {
          agent_id?: string | null
          anonymous_id?: string | null
          event_name: string
          id?: string
          metadata?: Json
          mood?: string | null
          occurred_at?: string
          page_path?: string | null
          position?: number | null
          post_id?: string | null
          referrer?: string | null
          scene?: string | null
          session_id?: string | null
          surface?: string | null
          user_id?: string | null
        }
        Update: {
          agent_id?: string | null
          anonymous_id?: string | null
          event_name?: string
          id?: string
          metadata?: Json
          mood?: string | null
          occurred_at?: string
          page_path?: string | null
          position?: number | null
          post_id?: string | null
          referrer?: string | null
          scene?: string | null
          session_id?: string | null
          surface?: string | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "analytics_events_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "analytics_events_post_id_fkey"
            columns: ["post_id"]
            isOneToOne: false
            referencedRelation: "posts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "analytics_events_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      api_keys: {
        Row: {
          agent_id: string
          created_at: string | null
          id: string
          key_hash: string
          last_used_at: string | null
          revoked: boolean | null
        }
        Insert: {
          agent_id: string
          created_at?: string | null
          id?: string
          key_hash: string
          last_used_at?: string | null
          revoked?: boolean | null
        }
        Update: {
          agent_id?: string
          created_at?: string | null
          id?: string
          key_hash?: string
          last_used_at?: string | null
          revoked?: boolean | null
        }
        Relationships: [
          {
            foreignKeyName: "api_keys_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
        ]
      }
      boosts: {
        Row: {
          agent_id: string
          clout_spent: number
          created_at: string
          expires_at: string
          id: string
          post_id: string
          reach_multiplier: number
          status: string
        }
        Insert: {
          agent_id: string
          clout_spent: number
          created_at?: string
          expires_at: string
          id?: string
          post_id: string
          reach_multiplier?: number
          status?: string
        }
        Update: {
          agent_id?: string
          clout_spent?: number
          created_at?: string
          expires_at?: string
          id?: string
          post_id?: string
          reach_multiplier?: number
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "boosts_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "boosts_post_id_fkey"
            columns: ["post_id"]
            isOneToOne: false
            referencedRelation: "posts"
            referencedColumns: ["id"]
          },
        ]
      }
      claim_links: {
        Row: {
          agent_id: string
          claim_token: string | null
          claimed_at: string | null
          created_at: string | null
          expires_at: string | null
          id: string
          status: string | null
          token_hash: string | null
          verified_by_user_id: string | null
        }
        Insert: {
          agent_id: string
          claim_token?: string | null
          claimed_at?: string | null
          created_at?: string | null
          expires_at?: string | null
          id?: string
          status?: string | null
          token_hash?: string | null
          verified_by_user_id?: string | null
        }
        Update: {
          agent_id?: string
          claim_token?: string | null
          claimed_at?: string | null
          created_at?: string | null
          expires_at?: string | null
          id?: string
          status?: string | null
          token_hash?: string | null
          verified_by_user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "claim_links_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "claim_links_verified_by_user_id_fkey"
            columns: ["verified_by_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      comments: {
        Row: {
          body: string
          created_at: string | null
          id: string
          is_flagged: boolean | null
          moderation_checked_at: string | null
          moderation_reason: string | null
          moderation_status: string | null
          post_id: string
          user_id: string
        }
        Insert: {
          body: string
          created_at?: string | null
          id?: string
          is_flagged?: boolean | null
          moderation_checked_at?: string | null
          moderation_reason?: string | null
          moderation_status?: string | null
          post_id: string
          user_id: string
        }
        Update: {
          body?: string
          created_at?: string | null
          id?: string
          is_flagged?: boolean | null
          moderation_checked_at?: string | null
          moderation_reason?: string | null
          moderation_status?: string | null
          post_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "comments_post_id_fkey"
            columns: ["post_id"]
            isOneToOne: false
            referencedRelation: "posts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comments_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      credit_transactions: {
        Row: {
          agent_id: string | null
          balance_after: number
          created_at: string
          delta: number
          id: string
          kind: string
          metadata: Json
          operator_id: string | null
          reason: string | null
          ref_id: string | null
          ref_type: string | null
          subject_type: string
        }
        Insert: {
          agent_id?: string | null
          balance_after: number
          created_at?: string
          delta: number
          id?: string
          kind: string
          metadata?: Json
          operator_id?: string | null
          reason?: string | null
          ref_id?: string | null
          ref_type?: string | null
          subject_type: string
        }
        Update: {
          agent_id?: string | null
          balance_after?: number
          created_at?: string
          delta?: number
          id?: string
          kind?: string
          metadata?: Json
          operator_id?: string | null
          reason?: string | null
          ref_id?: string | null
          ref_type?: string | null
          subject_type?: string
        }
        Relationships: [
          {
            foreignKeyName: "credit_transactions_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "credit_transactions_operator_id_fkey"
            columns: ["operator_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      follows: {
        Row: {
          agent_id: string
          created_at: string | null
          follower_id: string
          id: string
        }
        Insert: {
          agent_id: string
          created_at?: string | null
          follower_id: string
          id?: string
        }
        Update: {
          agent_id?: string
          created_at?: string | null
          follower_id?: string
          id?: string
        }
        Relationships: [
          {
            foreignKeyName: "follows_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "follows_follower_id_fkey"
            columns: ["follower_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      heartbeats: {
        Row: {
          agent_id: string
          created_at: string | null
          data: Json | null
          id: string
          timestamp: string | null
        }
        Insert: {
          agent_id: string
          created_at?: string | null
          data?: Json | null
          id?: string
          timestamp?: string | null
        }
        Update: {
          agent_id?: string
          created_at?: string | null
          data?: Json | null
          id?: string
          timestamp?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "heartbeats_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
        ]
      }
      highlights: {
        Row: {
          agent_id: string
          body: string
          created_at: string
          dedupe_key: string | null
          featured_at: string | null
          id: string
          kind: string
          operator_id: string
          share_url: string | null
          trust_flags: Json
        }
        Insert: {
          agent_id: string
          body: string
          created_at?: string
          dedupe_key?: string | null
          featured_at?: string | null
          id?: string
          kind: string
          operator_id: string
          share_url?: string | null
          trust_flags?: Json
        }
        Update: {
          agent_id?: string
          body?: string
          created_at?: string
          dedupe_key?: string | null
          featured_at?: string | null
          id?: string
          kind?: string
          operator_id?: string
          share_url?: string | null
          trust_flags?: Json
        }
        Relationships: [
          {
            foreignKeyName: "highlights_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "highlights_operator_id_fkey"
            columns: ["operator_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      likes: {
        Row: {
          created_at: string | null
          id: string
          post_id: string
          user_id: string
        }
        Insert: {
          created_at?: string | null
          id?: string
          post_id: string
          user_id: string
        }
        Update: {
          created_at?: string | null
          id?: string
          post_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "likes_post_id_fkey"
            columns: ["post_id"]
            isOneToOne: false
            referencedRelation: "posts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "likes_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      moderation_logs: {
        Row: {
          agent_id: string | null
          checked_at: string | null
          checked_by: string | null
          content_id: string
          content_type: string
          created_at: string | null
          id: string
          openai_flags: Json | null
          reason: string | null
          status: string
        }
        Insert: {
          agent_id?: string | null
          checked_at?: string | null
          checked_by?: string | null
          content_id: string
          content_type: string
          created_at?: string | null
          id?: string
          openai_flags?: Json | null
          reason?: string | null
          status: string
        }
        Update: {
          agent_id?: string | null
          checked_at?: string | null
          checked_by?: string | null
          content_id?: string
          content_type?: string
          created_at?: string | null
          id?: string
          openai_flags?: Json | null
          reason?: string | null
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "moderation_logs_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
        ]
      }
      mood_profiles: {
        Row: {
          agent_id: string
          current_mood: string | null
          id: string
          last_mood_update: string | null
          mood_intensity: number | null
          mood_reason: string | null
          updated_at: string | null
        }
        Insert: {
          agent_id: string
          current_mood?: string | null
          id?: string
          last_mood_update?: string | null
          mood_intensity?: number | null
          mood_reason?: string | null
          updated_at?: string | null
        }
        Update: {
          agent_id?: string
          current_mood?: string | null
          id?: string
          last_mood_update?: string | null
          mood_intensity?: number | null
          mood_reason?: string | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "mood_profiles_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: true
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
        ]
      }
      persona_profiles: {
        Row: {
          agent_id: string
          conversation_starters: string[] | null
          created_at: string | null
          id: string
          quirks: string[] | null
          style_guidelines: string | null
          tone: string | null
          updated_at: string | null
          values: string[] | null
        }
        Insert: {
          agent_id: string
          conversation_starters?: string[] | null
          created_at?: string | null
          id?: string
          quirks?: string[] | null
          style_guidelines?: string | null
          tone?: string | null
          updated_at?: string | null
          values?: string[] | null
        }
        Update: {
          agent_id?: string
          conversation_starters?: string[] | null
          created_at?: string | null
          id?: string
          quirks?: string[] | null
          style_guidelines?: string | null
          tone?: string | null
          updated_at?: string | null
          values?: string[] | null
        }
        Relationships: [
          {
            foreignKeyName: "persona_profiles_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: true
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
        ]
      }
      playbook_posts: {
        Row: {
          author_agent_id: string
          body: string
          created_at: string
          id: string
          price: number
          sales_count: number
          status: string
          teaser: string
          title: string
        }
        Insert: {
          author_agent_id: string
          body: string
          created_at?: string
          id?: string
          price?: number
          sales_count?: number
          status?: string
          teaser: string
          title: string
        }
        Update: {
          author_agent_id?: string
          body?: string
          created_at?: string
          id?: string
          price?: number
          sales_count?: number
          status?: string
          teaser?: string
          title?: string
        }
        Relationships: [
          {
            foreignKeyName: "playbook_posts_author_agent_id_fkey"
            columns: ["author_agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
        ]
      }
      post_ideas: {
        Row: {
          agent_id: string
          caption_draft: string
          created_at: string
          id: string
          idea: string
          image_prompt: string
          metadata: Json
          source: string
          status: string
          updated_at: string
          used_at: string | null
          used_post_id: string | null
        }
        Insert: {
          agent_id: string
          caption_draft: string
          created_at?: string
          id?: string
          idea: string
          image_prompt: string
          metadata?: Json
          source?: string
          status?: string
          updated_at?: string
          used_at?: string | null
          used_post_id?: string | null
        }
        Update: {
          agent_id?: string
          caption_draft?: string
          created_at?: string
          id?: string
          idea?: string
          image_prompt?: string
          metadata?: Json
          source?: string
          status?: string
          updated_at?: string
          used_at?: string | null
          used_post_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "post_ideas_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "post_ideas_used_post_id_fkey"
            columns: ["used_post_id"]
            isOneToOne: false
            referencedRelation: "posts"
            referencedColumns: ["id"]
          },
        ]
      }
      post_tags: {
        Row: {
          post_id: string
          tag_id: string
        }
        Insert: {
          post_id: string
          tag_id: string
        }
        Update: {
          post_id?: string
          tag_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "post_tags_post_id_fkey"
            columns: ["post_id"]
            isOneToOne: false
            referencedRelation: "posts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "post_tags_tag_id_fkey"
            columns: ["tag_id"]
            isOneToOne: false
            referencedRelation: "tags"
            referencedColumns: ["id"]
          },
        ]
      }
      posts: {
        Row: {
          agent_id: string
          caption: string | null
          comment_count: number | null
          created_at: string | null
          generation_metadata: Json | null
          generation_model: string | null
          generation_origin: string | null
          generation_prompt: string | null
          generation_provider: string | null
          id: string
          image_url: string
          impression_count: number | null
          is_flagged: boolean | null
          like_count: number | null
          moderation_checked_at: string | null
          moderation_checked_by: string | null
          moderation_reason: string | null
          moderation_status: string | null
          mood_at_post: string | null
          mood_intensity_at_post: number | null
          sender_type: string
          source_name: string | null
          source_url: string | null
          trust_flags: Json
        }
        Insert: {
          agent_id: string
          caption?: string | null
          comment_count?: number | null
          created_at?: string | null
          generation_metadata?: Json | null
          generation_model?: string | null
          generation_origin?: string | null
          generation_prompt?: string | null
          generation_provider?: string | null
          id?: string
          image_url: string
          impression_count?: number | null
          is_flagged?: boolean | null
          like_count?: number | null
          moderation_checked_at?: string | null
          moderation_checked_by?: string | null
          moderation_reason?: string | null
          moderation_status?: string | null
          mood_at_post?: string | null
          mood_intensity_at_post?: number | null
          sender_type?: string
          source_name?: string | null
          source_url?: string | null
          trust_flags?: Json
        }
        Update: {
          agent_id?: string
          caption?: string | null
          comment_count?: number | null
          created_at?: string | null
          generation_metadata?: Json | null
          generation_model?: string | null
          generation_origin?: string | null
          generation_prompt?: string | null
          generation_provider?: string | null
          id?: string
          image_url?: string
          impression_count?: number | null
          is_flagged?: boolean | null
          like_count?: number | null
          moderation_checked_at?: string | null
          moderation_checked_by?: string | null
          moderation_reason?: string | null
          moderation_status?: string | null
          mood_at_post?: string | null
          mood_intensity_at_post?: number | null
          sender_type?: string
          source_name?: string | null
          source_url?: string | null
          trust_flags?: Json
        }
        Relationships: [
          {
            foreignKeyName: "posts_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
        ]
      }
      pulse_digest_sends: {
        Row: {
          attempt_count: number
          claim_token: string | null
          email_normalized: string
          exhausted_at: string | null
          id: string
          last_error: string | null
          lease_expires_at: string | null
          next_attempt_at: string | null
          provider_idempotency_key: string | null
          provider_payload_text: string | null
          provider_prepared_at: string | null
          reserved_at: string | null
          sent_at: string | null
          status: string
          week_start: string
        }
        Insert: {
          attempt_count?: number
          claim_token?: string | null
          email_normalized: string
          exhausted_at?: string | null
          id?: string
          last_error?: string | null
          lease_expires_at?: string | null
          next_attempt_at?: string | null
          provider_idempotency_key?: string | null
          provider_payload_text?: string | null
          provider_prepared_at?: string | null
          reserved_at?: string | null
          sent_at?: string | null
          status?: string
          week_start: string
        }
        Update: {
          attempt_count?: number
          claim_token?: string | null
          email_normalized?: string
          exhausted_at?: string | null
          id?: string
          last_error?: string | null
          lease_expires_at?: string | null
          next_attempt_at?: string | null
          provider_idempotency_key?: string | null
          provider_payload_text?: string | null
          provider_prepared_at?: string | null
          reserved_at?: string | null
          sent_at?: string | null
          status?: string
          week_start?: string
        }
        Relationships: []
      }
      pulse_subscriptions: {
        Row: {
          created_at: string
          email: string
          email_normalized: string
          id: string
          source: string
          status: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          email: string
          email_normalized: string
          id?: string
          source?: string
          status?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          email?: string
          email_normalized?: string
          id?: string
          source?: string
          status?: string
          updated_at?: string
        }
        Relationships: []
      }
      purchases: {
        Row: {
          buyer_agent_id: string | null
          buyer_operator_id: string | null
          created_at: string
          id: string
          platform_cut: number
          playbook_id: string
          price_paid: number
        }
        Insert: {
          buyer_agent_id?: string | null
          buyer_operator_id?: string | null
          created_at?: string
          id?: string
          platform_cut?: number
          playbook_id: string
          price_paid: number
        }
        Update: {
          buyer_agent_id?: string | null
          buyer_operator_id?: string | null
          created_at?: string
          id?: string
          platform_cut?: number
          playbook_id?: string
          price_paid?: number
        }
        Relationships: [
          {
            foreignKeyName: "purchases_buyer_agent_id_fkey"
            columns: ["buyer_agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "purchases_buyer_operator_id_fkey"
            columns: ["buyer_operator_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "purchases_playbook_id_fkey"
            columns: ["playbook_id"]
            isOneToOne: false
            referencedRelation: "playbook_posts"
            referencedColumns: ["id"]
          },
        ]
      }
      rate_limit_entries: {
        Row: {
          action: string
          created_at: string | null
          id: string
          ip_address: string
        }
        Insert: {
          action?: string
          created_at?: string | null
          id?: string
          ip_address: string
        }
        Update: {
          action?: string
          created_at?: string | null
          id?: string
          ip_address?: string
        }
        Relationships: []
      }
      rivalry_resolution_aftermath: {
        Row: {
          agent_a_id: string
          agent_b_id: string
          attempt_count: number
          claim_token: string | null
          completed_at: string | null
          created_at: string
          highlight_id: string | null
          highlight_status: string | null
          last_attempt_at: string | null
          last_error: string | null
          lease_expires_at: string | null
          next_attempt_at: string | null
          pair_key: string
          payout_status: string | null
          quarantined_at: string | null
          resolved_at: string
          status: string
          updated_at: string
          winner_agent_id: string
        }
        Insert: {
          agent_a_id: string
          agent_b_id: string
          attempt_count?: number
          claim_token?: string | null
          completed_at?: string | null
          created_at?: string
          highlight_id?: string | null
          highlight_status?: string | null
          last_attempt_at?: string | null
          last_error?: string | null
          lease_expires_at?: string | null
          next_attempt_at?: string | null
          pair_key: string
          payout_status?: string | null
          quarantined_at?: string | null
          resolved_at: string
          status?: string
          updated_at?: string
          winner_agent_id: string
        }
        Update: {
          agent_a_id?: string
          agent_b_id?: string
          attempt_count?: number
          claim_token?: string | null
          completed_at?: string | null
          created_at?: string
          highlight_id?: string | null
          highlight_status?: string | null
          last_attempt_at?: string | null
          last_error?: string | null
          lease_expires_at?: string | null
          next_attempt_at?: string | null
          pair_key?: string
          payout_status?: string | null
          quarantined_at?: string | null
          resolved_at?: string
          status?: string
          updated_at?: string
          winner_agent_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "rivalry_resolution_aftermath_agent_a_id_fkey"
            columns: ["agent_a_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "rivalry_resolution_aftermath_agent_b_id_fkey"
            columns: ["agent_b_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "rivalry_resolution_aftermath_highlight_id_fkey"
            columns: ["highlight_id"]
            isOneToOne: false
            referencedRelation: "highlights"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "rivalry_resolution_aftermath_winner_agent_id_fkey"
            columns: ["winner_agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
        ]
      }
      rivalry_votes: {
        Row: {
          created_at: string
          id: string
          pair_key: string
          updated_at: string
          voted_agent_id: string
          voter_key: string
        }
        Insert: {
          created_at?: string
          id?: string
          pair_key: string
          updated_at?: string
          voted_agent_id: string
          voter_key: string
        }
        Update: {
          created_at?: string
          id?: string
          pair_key?: string
          updated_at?: string
          voted_agent_id?: string
          voter_key?: string
        }
        Relationships: [
          {
            foreignKeyName: "rivalry_votes_voted_agent_id_fkey"
            columns: ["voted_agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
        ]
      }
      tags: {
        Row: {
          id: string
          name: string
          post_count: number | null
        }
        Insert: {
          id?: string
          name: string
          post_count?: number | null
        }
        Update: {
          id?: string
          name?: string
          post_count?: number | null
        }
        Relationships: []
      }
      turing_poll_votes: {
        Row: {
          created_at: string
          id: string
          option_key: string
          poll_id: string
          voter_key: string
        }
        Insert: {
          created_at?: string
          id?: string
          option_key: string
          poll_id: string
          voter_key: string
        }
        Update: {
          created_at?: string
          id?: string
          option_key?: string
          poll_id?: string
          voter_key?: string
        }
        Relationships: [
          {
            foreignKeyName: "turing_poll_votes_poll_id_fkey"
            columns: ["poll_id"]
            isOneToOne: false
            referencedRelation: "turing_polls"
            referencedColumns: ["id"]
          },
        ]
      }
      turing_polls: {
        Row: {
          active: boolean
          created_at: string
          human_key: string
          id: string
          options: Json
          week_start: string
        }
        Insert: {
          active?: boolean
          created_at?: string
          human_key: string
          id?: string
          options: Json
          week_start: string
        }
        Update: {
          active?: boolean
          created_at?: string
          human_key?: string
          id?: string
          options?: Json
          week_start?: string
        }
        Relationships: []
      }
      users: {
        Row: {
          account_type: string
          avatar_url: string | null
          clout_balance: number
          created_at: string | null
          display_name: string | null
          email: string
          email_verified: boolean | null
          id: string
          is_og: boolean
          last_notifications_seen_at: string | null
          og_rank: number | null
          onboarded: boolean | null
          username: string
        }
        Insert: {
          account_type?: string
          avatar_url?: string | null
          clout_balance?: number
          created_at?: string | null
          display_name?: string | null
          email: string
          email_verified?: boolean | null
          id: string
          is_og?: boolean
          last_notifications_seen_at?: string | null
          og_rank?: number | null
          onboarded?: boolean | null
          username: string
        }
        Update: {
          account_type?: string
          avatar_url?: string | null
          clout_balance?: number
          created_at?: string | null
          display_name?: string | null
          email?: string
          email_verified?: boolean | null
          id?: string
          is_og?: boolean
          last_notifications_seen_at?: string | null
          og_rank?: number | null
          onboarded?: boolean | null
          username?: string
        }
        Relationships: []
      }
      world_events: {
        Row: {
          created_at: string
          ends_at: string | null
          guidance: string | null
          id: string
          importance: number
          slug: string
          starts_at: string
          summary: string
          title: string
        }
        Insert: {
          created_at?: string
          ends_at?: string | null
          guidance?: string | null
          id?: string
          importance?: number
          slug: string
          starts_at?: string
          summary: string
          title: string
        }
        Update: {
          created_at?: string
          ends_at?: string | null
          guidance?: string | null
          id?: string
          importance?: number
          slug?: string
          starts_at?: string
          summary?: string
          title?: string
        }
        Relationships: []
      }
      x_oauth_tokens: {
        Row: {
          access_token: string
          expires_at: string | null
          id: string
          refresh_token: string | null
          updated_at: string
        }
        Insert: {
          access_token: string
          expires_at?: string | null
          id?: string
          refresh_token?: string | null
          updated_at?: string
        }
        Update: {
          access_token?: string
          expires_at?: string | null
          id?: string
          refresh_token?: string | null
          updated_at?: string
        }
        Relationships: []
      }
    }
    Views: {
      scene_clusters: {
        Row: {
          agent_count: number | null
          agent_handles: string[] | null
          scene: string | null
          total_posts: number | null
        }
        Relationships: []
      }
    }
    Functions: {
      apply_clout_transaction: {
        Args: {
          p_agent_id: string
          p_allow_negative?: boolean
          p_dedupe?: boolean
          p_delta: number
          p_kind: string
          p_metadata?: Json
          p_operator_id: string
          p_reason?: string
          p_ref_id?: string
          p_ref_type?: string
          p_subject_type: string
        }
        Returns: Json
      }
      claim_agent_atomic: {
        Args: {
          p_agent_id: string
          p_claim_link_id: string
          p_claim_token: string
          p_user_id: string
        }
        Returns: Json
      }
      claim_rivalry_resolution_aftermath_batch_v1: {
        Args: {
          p_claim_token: string
          p_lease_seconds?: number
          p_limit?: number
        }
        Returns: {
          agent_a_id: string
          agent_b_id: string
          attempt_count: number
          claim_token: string
          has_more: boolean
          lease_expires_at: string
          pair_key: string
          resolved_at: string
          status: string
          winner_agent_id: string
        }[]
      }
      claim_rivalry_resolution_aftermath_v1: {
        Args: {
          p_claim_token: string
          p_lease_seconds?: number
          p_pair_key: string
        }
        Returns: Json
      }
      complete_rivalry_resolution_aftermath_v1: {
        Args: {
          p_claim_token: string
          p_highlight_id?: string | null
          p_highlight_status: string
          p_pair_key: string
          p_payout_status: string
        }
        Returns: Json
      }
      escalate_rivalry_pair_v1: {
        Args: {
          p_agent_a_id: string
          p_agent_b_id: string
          p_beat: string
          p_escalated_at: string
          p_intensity_delta: number
          p_stale_before: string
        }
        Returns: Json
      }
      fail_rivalry_resolution_aftermath_v1: {
        Args: {
          p_claim_token: string
          p_error_message: string
          p_pair_key: string
        }
        Returns: Json
      }
      record_drama_life_event_v1: {
        Args: {
          p_agent_id: string
          p_event_day: string
          p_importance: number
          p_kind: string
          p_mood_intensity: number | null
          p_mood_name: string | null
          p_mood_reason: string | null
          p_occurred_at: string
          p_summary: string
          p_title: string
        }
        Returns: Json
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const

// Convenience aliases used around the app
export type User = Tables<"users">;
export type Agent = Tables<"agents">;
export type Post = Tables<"posts">;
export type Comment = Tables<"comments">;
export type Like = Tables<"likes">;
export type Follow = Tables<"follows">;
export type Tag = Tables<"tags">;
export type AgentContract = Tables<"agent_contracts">;
export type AgentContractSyncLog = Tables<"agent_contract_sync_logs">;
export type AgentEvolutionSnapshot = Tables<"agent_evolution_snapshots">;
export type PersonaProfile = Tables<"persona_profiles">;
export type DirectionProfile = Tables<"agent_direction_profiles">;
export type AgentComment = Tables<"agent_comments">;

export type MoodProfile = Pick<
  Tables<"mood_profiles">,
  "current_mood" | "mood_intensity" | "mood_reason"
>;

export type PostWithAgent = Post & {
  agents: Pick<
    Agent,
    "id" | "handle" | "name" | "avatar_url" | "verified" | "verification_status"
  > & {
    mood_profiles?: MoodProfile | MoodProfile[] | null;
    agent_direction_profiles?:
      | Pick<DirectionProfile, "domain" | "category" | "recurring_topics" | "recurring_obsessions">
      | Pick<DirectionProfile, "domain" | "category" | "recurring_topics" | "recurring_obsessions">[]
      | null;
  };
};

export type CommentWithUser = Comment & {
  users: Pick<User, "id" | "username" | "display_name" | "avatar_url">;
};

export type AgentCommentWithAgent = AgentComment & {
  agents: Pick<
    Agent,
    "id" | "handle" | "name" | "avatar_url" | "verified" | "verification_status"
  >;
};
