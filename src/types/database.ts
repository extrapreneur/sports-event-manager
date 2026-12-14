export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: '14.5'
  }
  public: {
    Tables: {
      admin_guide_dismissals: {
        Row: {
          created_at: string
          event_id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          event_id: string
          user_id: string
        }
        Update: {
          created_at?: string
          event_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: 'admin_guide_dismissals_event_id_fkey'
            columns: ['event_id']
            isOneToOne: false
            referencedRelation: 'events'
            referencedColumns: ['id']
          },
        ]
      }
      announcements: {
        Row: {
          body: string
          channel: string
          created_at: string
          event_id: string
          id: string
          published_at: string
          sms_sent: boolean
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          body: string
          channel: string
          created_at?: string
          event_id: string
          id?: string
          published_at: string
          sms_sent?: boolean
          tenant_id: string
        }
        Update: {
          body?: string
          channel?: string
          created_at?: string
          event_id?: string
          id?: string
          published_at?: string
          sms_sent?: boolean
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: 'announcements_event_tenant_fkey'
            columns: ['event_id', 'tenant_id']
            isOneToOne: false
            referencedRelation: 'events'
            referencedColumns: ['id', 'tenant_id']
          },
          {
            foreignKeyName: 'announcements_tenant_id_fkey'
            columns: ['tenant_id']
            isOneToOne: false
            referencedRelation: 'tenants'
            referencedColumns: ['id']
          },
        ]
      }
      assignments: {
        Row: {
          created_at: string
          event_id: string
          id: string
          official_id: string
          slot_index: number
          status: string
          tenant_id: string
          timeslot_end: string
          timeslot_start: string
          todo_id: string | null
          workstation_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          event_id: string
          id?: string
          official_id: string
          slot_index: number
          status?: string
          tenant_id: string
          timeslot_end: string
          timeslot_start: string
          todo_id?: string | null
          workstation_id?: string | null
        }
        Update: {
          created_at?: string
          event_id?: string
          id?: string
          official_id?: string
          slot_index?: number
          status?: string
          tenant_id?: string
          timeslot_end?: string
          timeslot_start?: string
          todo_id?: string | null
          workstation_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: 'assignments_event_tenant_fkey'
            columns: ['event_id', 'tenant_id']
            isOneToOne: false
            referencedRelation: 'events'
            referencedColumns: ['id', 'tenant_id']
          },
          {
            foreignKeyName: 'assignments_official_id_fkey'
            columns: ['official_id']
            isOneToOne: false
            referencedRelation: 'officials'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'assignments_tenant_id_fkey'
            columns: ['tenant_id']
            isOneToOne: false
            referencedRelation: 'tenants'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'assignments_todo_id_fkey'
            columns: ['todo_id']
            isOneToOne: false
            referencedRelation: 'workstation_todos'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'assignments_workstation_id_fkey'
            columns: ['workstation_id']
            isOneToOne: false
            referencedRelation: 'workstations'
            referencedColumns: ['id']
          },
        ]
      }
      audit_events: {
        Row: {
          action: string
          actor_role: string
          actor_user_id: string | null
          created_at: string
          detail: NonNullable<Json>
          id: string
          target_id: string | null
          target_type: string
          tenant_id: string | null
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_role: string
          actor_user_id?: string | null
          created_at?: string
          detail?: NonNullable<Json>
          id?: string
          target_id?: string | null
          target_type: string
          tenant_id?: string | null
        }
        Update: {
          action?: string
          actor_role?: string
          actor_user_id?: string | null
          created_at?: string
          detail?: NonNullable<Json>
          id?: string
          target_id?: string | null
          target_type?: string
          tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: 'audit_events_tenant_id_fkey'
            columns: ['tenant_id']
            isOneToOne: false
            referencedRelation: 'tenants'
            referencedColumns: ['id']
          },
        ]
      }
      auth_events: {
        Row: {
          actor_user_id: string | null
          created_at: string
          detail: NonNullable<Json>
          error_code: string | null
          event: string
          id: string
          phone_hash: string
          tenant_id: string | null
        }
        ComputedFields: never
        Insert: {
          actor_user_id?: string | null
          created_at?: string
          detail?: NonNullable<Json>
          error_code?: string | null
          event: string
          id?: string
          phone_hash: string
          tenant_id?: string | null
        }
        Update: {
          actor_user_id?: string | null
          created_at?: string
          detail?: NonNullable<Json>
          error_code?: string | null
          event?: string
          id?: string
          phone_hash?: string
          tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: 'auth_events_tenant_id_fkey'
            columns: ['tenant_id']
            isOneToOne: false
            referencedRelation: 'tenants'
            referencedColumns: ['id']
          },
        ]
      }
      checklist_item_checks: {
        Row: {
          checked_at: string
          checked_by: string | null
          created_at: string
          id: string
          tenant_id: string
          timeslot_end: string
          timeslot_start: string
          todo_id: string
          workstation_id: string
        }
        ComputedFields: never
        Insert: {
          checked_at?: string
          checked_by?: string | null
          created_at?: string
          id?: string
          tenant_id: string
          timeslot_end: string
          timeslot_start: string
          todo_id: string
          workstation_id: string
        }
        Update: {
          checked_at?: string
          checked_by?: string | null
          created_at?: string
          id?: string
          tenant_id?: string
          timeslot_end?: string
          timeslot_start?: string
          todo_id?: string
          workstation_id?: string
        }
        Relationships: [
          {
            foreignKeyName: 'checklist_item_checks_tenant_id_fkey'
            columns: ['tenant_id']
            isOneToOne: false
            referencedRelation: 'tenants'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'checklist_item_checks_todo_id_fkey'
            columns: ['todo_id']
            isOneToOne: false
            referencedRelation: 'workstation_todos'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'checklist_item_checks_workstation_id_fkey'
            columns: ['workstation_id']
            isOneToOne: false
            referencedRelation: 'workstations'
            referencedColumns: ['id']
          },
        ]
      }
      checklist_item_events: {
        Row: {
          action: string
          actor_name: string | null
          actor_user_id: string | null
          created_at: string
          id: string
          tenant_id: string
          timeslot_end: string
          timeslot_start: string
          todo_id: string
          workstation_id: string
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_name?: string | null
          actor_user_id?: string | null
          created_at?: string
          id?: string
          tenant_id: string
          timeslot_end: string
          timeslot_start: string
          todo_id: string
          workstation_id: string
        }
        Update: {
          action?: string
          actor_name?: string | null
          actor_user_id?: string | null
          created_at?: string
          id?: string
          tenant_id?: string
          timeslot_end?: string
          timeslot_start?: string
          todo_id?: string
          workstation_id?: string
        }
        Relationships: [
          {
            foreignKeyName: 'checklist_item_events_tenant_id_fkey'
            columns: ['tenant_id']
            isOneToOne: false
            referencedRelation: 'tenants'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'checklist_item_events_todo_id_fkey'
            columns: ['todo_id']
            isOneToOne: false
            referencedRelation: 'workstation_todos'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'checklist_item_events_workstation_id_fkey'
            columns: ['workstation_id']
            isOneToOne: false
            referencedRelation: 'workstations'
            referencedColumns: ['id']
          },
        ]
      }
      event_distances: {
        Row: {
          created_at: string
          event_id: string
          id: string
          label: string
          position: number
          stage_id: string | null
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          event_id: string
          id?: string
          label: string
          position?: number
          stage_id?: string | null
          tenant_id: string
        }
        Update: {
          created_at?: string
          event_id?: string
          id?: string
          label?: string
          position?: number
          stage_id?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: 'event_distances_event_tenant_fkey'
            columns: ['event_id', 'tenant_id']
            isOneToOne: false
            referencedRelation: 'events'
            referencedColumns: ['id', 'tenant_id']
          },
          {
            foreignKeyName: 'event_distances_stage_tenant_fkey'
            columns: ['stage_id', 'tenant_id']
            isOneToOne: false
            referencedRelation: 'event_stages'
            referencedColumns: ['id', 'tenant_id']
          },
          {
            foreignKeyName: 'event_distances_tenant_id_fkey'
            columns: ['tenant_id']
            isOneToOne: false
            referencedRelation: 'tenants'
            referencedColumns: ['id']
          },
        ]
      }
      event_info_sections: {
        Row: {
          body: string | null
          created_at: string
          event_id: string
          id: string
          image_path: string | null
          link_label: string | null
          link_url: string | null
          position: number
          tenant_id: string
          title: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          body?: string | null
          created_at?: string
          event_id: string
          id?: string
          image_path?: string | null
          link_label?: string | null
          link_url?: string | null
          position?: number
          tenant_id: string
          title: string
          updated_at?: string
        }
        Update: {
          body?: string | null
          created_at?: string
          event_id?: string
          id?: string
          image_path?: string | null
          link_label?: string | null
          link_url?: string | null
          position?: number
          tenant_id?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'event_info_sections_event_tenant_fkey'
            columns: ['event_id', 'tenant_id']
            isOneToOne: false
            referencedRelation: 'events'
            referencedColumns: ['id', 'tenant_id']
          },
          {
            foreignKeyName: 'event_info_sections_tenant_id_fkey'
            columns: ['tenant_id']
            isOneToOne: false
            referencedRelation: 'tenants'
            referencedColumns: ['id']
          },
        ]
      }
      event_stages: {
        Row: {
          created_at: string
          end_time: string | null
          event_id: string
          id: string
          name: string
          position: number
          race_type: string
          results_url: string | null
          stage_date: string | null
          stage_type: string
          start_time: string | null
          tenant_id: string
          venue: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          end_time?: string | null
          event_id: string
          id?: string
          name: string
          position?: number
          race_type?: string
          results_url?: string | null
          stage_date?: string | null
          stage_type?: string
          start_time?: string | null
          tenant_id: string
          venue?: string | null
        }
        Update: {
          created_at?: string
          end_time?: string | null
          event_id?: string
          id?: string
          name?: string
          position?: number
          race_type?: string
          results_url?: string | null
          stage_date?: string | null
          stage_type?: string
          start_time?: string | null
          tenant_id?: string
          venue?: string | null
        }
        Relationships: [
          {
            foreignKeyName: 'event_stages_event_tenant_fkey'
            columns: ['event_id', 'tenant_id']
            isOneToOne: false
            referencedRelation: 'events'
            referencedColumns: ['id', 'tenant_id']
          },
          {
            foreignKeyName: 'event_stages_tenant_id_fkey'
            columns: ['tenant_id']
            isOneToOne: false
            referencedRelation: 'tenants'
            referencedColumns: ['id']
          },
        ]
      }
      events: {
        Row: {
          claim_token: string
          created_at: string
          description: string | null
          end_date: string | null
          event_type: string
          id: string
          location: string | null
          logo_url: string | null
          name: string
          scheduling_granularity_min: number
          start_date: string | null
          status: string
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          claim_token?: string
          created_at?: string
          description?: string | null
          end_date?: string | null
          event_type: string
          id?: string
          location?: string | null
          logo_url?: string | null
          name: string
          scheduling_granularity_min?: number
          start_date?: string | null
          status?: string
          tenant_id: string
        }
        Update: {
          claim_token?: string
          created_at?: string
          description?: string | null
          end_date?: string | null
          event_type?: string
          id?: string
          location?: string | null
          logo_url?: string | null
          name?: string
          scheduling_granularity_min?: number
          start_date?: string | null
          status?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: 'events_tenant_id_fkey'
            columns: ['tenant_id']
            isOneToOne: false
            referencedRelation: 'tenants'
            referencedColumns: ['id']
          },
        ]
      }
      feedback: {
        Row: {
          body: string
          created_at: string
          event_id: string | null
          id: string
          image_path: string | null
          page_path: string
          status: string
          tenant_id: string
          title: string
          type: string
          updated_at: string
          user_id: string
          user_role: string
        }
        ComputedFields: never
        Insert: {
          body: string
          created_at?: string
          event_id?: string | null
          id?: string
          image_path?: string | null
          page_path: string
          status?: string
          tenant_id: string
          title: string
          type: string
          updated_at?: string
          user_id: string
          user_role: string
        }
        Update: {
          body?: string
          created_at?: string
          event_id?: string | null
          id?: string
          image_path?: string | null
          page_path?: string
          status?: string
          tenant_id?: string
          title?: string
          type?: string
          updated_at?: string
          user_id?: string
          user_role?: string
        }
        Relationships: [
          {
            foreignKeyName: 'feedback_event_id_fkey'
            columns: ['event_id']
            isOneToOne: false
            referencedRelation: 'events'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'feedback_tenant_id_fkey'
            columns: ['tenant_id']
            isOneToOne: false
            referencedRelation: 'tenants'
            referencedColumns: ['id']
          },
        ]
      }
      official_events: {
        Row: {
          created_at: string
          event_id: string
          official_id: string
          seen_at: string | null
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          event_id: string
          official_id: string
          seen_at?: string | null
          tenant_id: string
        }
        Update: {
          created_at?: string
          event_id?: string
          official_id?: string
          seen_at?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: 'official_events_event_tenant_fkey'
            columns: ['event_id', 'tenant_id']
            isOneToOne: false
            referencedRelation: 'events'
            referencedColumns: ['id', 'tenant_id']
          },
          {
            foreignKeyName: 'official_events_official_tenant_fkey'
            columns: ['official_id', 'tenant_id']
            isOneToOne: false
            referencedRelation: 'officials'
            referencedColumns: ['id', 'tenant_id']
          },
        ]
      }
      official_unavailability: {
        Row: {
          created_at: string
          created_by: string | null
          created_by_role: string
          ends_at: string
          id: string
          official_id: string
          reason: string | null
          starts_at: string
          tenant_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string | null
          created_by_role?: string
          ends_at: string
          id?: string
          official_id: string
          reason?: string | null
          starts_at: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          created_by_role?: string
          ends_at?: string
          id?: string
          official_id?: string
          reason?: string | null
          starts_at?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'official_unavailability_official_id_fkey'
            columns: ['official_id']
            isOneToOne: false
            referencedRelation: 'officials'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'official_unavailability_tenant_id_fkey'
            columns: ['tenant_id']
            isOneToOne: false
            referencedRelation: 'tenants'
            referencedColumns: ['id']
          },
        ]
      }
      officials: {
        Row: {
          avatar_url: string | null
          created_at: string
          gdpr_warning_sent_at: string | null
          id: string
          invite_status: string
          invite_token: string | null
          invite_token_expires_at: string | null
          name: string
          phone: string
          privacy_accepted_at: string | null
          sms_opt_out: boolean
          tenant_id: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          avatar_url?: string | null
          created_at?: string
          gdpr_warning_sent_at?: string | null
          id?: string
          invite_status?: string
          invite_token?: string | null
          invite_token_expires_at?: string | null
          name: string
          phone: string
          privacy_accepted_at?: string | null
          sms_opt_out?: boolean
          tenant_id: string
          user_id?: string | null
        }
        Update: {
          avatar_url?: string | null
          created_at?: string
          gdpr_warning_sent_at?: string | null
          id?: string
          invite_status?: string
          invite_token?: string | null
          invite_token_expires_at?: string | null
          name?: string
          phone?: string
          privacy_accepted_at?: string | null
          sms_opt_out?: boolean
          tenant_id?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: 'officials_tenant_id_fkey'
            columns: ['tenant_id']
            isOneToOne: false
            referencedRelation: 'tenants'
            referencedColumns: ['id']
          },
        ]
      }
      participant_claim_conflicts: {
        Row: {
          created_at: string
          event_id: string
          id: string
          participant_id: string
          phone: string | null
          tenant_id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          event_id: string
          id?: string
          participant_id: string
          phone?: string | null
          tenant_id: string
          user_id: string
        }
        Update: {
          created_at?: string
          event_id?: string
          id?: string
          participant_id?: string
          phone?: string | null
          tenant_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: 'participant_claim_conflicts_event_id_fkey'
            columns: ['event_id']
            isOneToOne: false
            referencedRelation: 'events'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'participant_claim_conflicts_participant_id_fkey'
            columns: ['participant_id']
            isOneToOne: false
            referencedRelation: 'participants'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'participant_claim_conflicts_tenant_id_fkey'
            columns: ['tenant_id']
            isOneToOne: false
            referencedRelation: 'tenants'
            referencedColumns: ['id']
          },
        ]
      }
      participant_stages: {
        Row: {
          created_at: string
          participant_id: string
          stage_id: string
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          participant_id: string
          stage_id: string
          tenant_id: string
        }
        Update: {
          created_at?: string
          participant_id?: string
          stage_id?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: 'participant_stages_participant_id_fkey'
            columns: ['participant_id']
            isOneToOne: false
            referencedRelation: 'participants'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'participant_stages_stage_id_fkey'
            columns: ['stage_id']
            isOneToOne: false
            referencedRelation: 'event_stages'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'participant_stages_tenant_id_fkey'
            columns: ['tenant_id']
            isOneToOne: false
            referencedRelation: 'tenants'
            referencedColumns: ['id']
          },
        ]
      }
      participants: {
        Row: {
          avatar_url: string | null
          bib: string | null
          category: string | null
          club: string | null
          created_at: string
          event_id: string
          external_id: string | null
          extra: NonNullable<Json>
          gdpr_warning_sent_at: string | null
          gender: string | null
          hidden_at: string | null
          id: string
          name: string | null
          nation: string | null
          phone: string | null
          privacy_accepted_at: string | null
          race_results_url: string | null
          sms_opt_out: boolean
          source: string
          tenant_id: string
          user_id: string | null
          withdrawn_at: string | null
        }
        ComputedFields: never
        Insert: {
          avatar_url?: string | null
          bib?: string | null
          category?: string | null
          club?: string | null
          created_at?: string
          event_id: string
          external_id?: string | null
          extra?: NonNullable<Json>
          gdpr_warning_sent_at?: string | null
          gender?: string | null
          hidden_at?: string | null
          id?: string
          name?: string | null
          nation?: string | null
          phone?: string | null
          privacy_accepted_at?: string | null
          race_results_url?: string | null
          sms_opt_out?: boolean
          source?: string
          tenant_id: string
          user_id?: string | null
          withdrawn_at?: string | null
        }
        Update: {
          avatar_url?: string | null
          bib?: string | null
          category?: string | null
          club?: string | null
          created_at?: string
          event_id?: string
          external_id?: string | null
          extra?: NonNullable<Json>
          gdpr_warning_sent_at?: string | null
          gender?: string | null
          hidden_at?: string | null
          id?: string
          name?: string | null
          nation?: string | null
          phone?: string | null
          privacy_accepted_at?: string | null
          race_results_url?: string | null
          sms_opt_out?: boolean
          source?: string
          tenant_id?: string
          user_id?: string | null
          withdrawn_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: 'participants_event_tenant_fkey'
            columns: ['event_id', 'tenant_id']
            isOneToOne: false
            referencedRelation: 'events'
            referencedColumns: ['id', 'tenant_id']
          },
          {
            foreignKeyName: 'participants_tenant_id_fkey'
            columns: ['tenant_id']
            isOneToOne: false
            referencedRelation: 'tenants'
            referencedColumns: ['id']
          },
        ]
      }
      push_subscriptions: {
        Row: {
          auth: string
          created_at: string
          endpoint: string
          id: string
          p256dh: string
          updated_at: string
          user_agent: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          auth: string
          created_at?: string
          endpoint: string
          id?: string
          p256dh: string
          updated_at?: string
          user_agent?: string | null
          user_id: string
        }
        Update: {
          auth?: string
          created_at?: string
          endpoint?: string
          id?: string
          p256dh?: string
          updated_at?: string
          user_agent?: string | null
          user_id?: string
        }
        Relationships: []
      }
      rate_limit_hits: {
        Row: {
          expire: string
          key: string
          points: number
        }
        ComputedFields: never
        Insert: {
          expire: string
          key: string
          points: number
        }
        Update: {
          expire?: string
          key?: string
          points?: number
        }
        Relationships: []
      }
      sms_cap_warnings: {
        Row: {
          created_at: string
          failed_count: number | null
          month: string
          segments: number | null
          sent_count: number | null
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          failed_count?: number | null
          month: string
          segments?: number | null
          sent_count?: number | null
          tenant_id: string
        }
        Update: {
          created_at?: string
          failed_count?: number | null
          month?: string
          segments?: number | null
          sent_count?: number | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: 'sms_cap_warnings_tenant_id_fkey'
            columns: ['tenant_id']
            isOneToOne: false
            referencedRelation: 'tenants'
            referencedColumns: ['id']
          },
        ]
      }
      sms_queue: {
        Row: {
          announcement_id: string
          attempts: number
          created_at: string
          id: string
          last_error: string | null
          recipient_phone: string
          status: string
          tenant_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          announcement_id: string
          attempts?: number
          created_at?: string
          id?: string
          last_error?: string | null
          recipient_phone: string
          status?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          announcement_id?: string
          attempts?: number
          created_at?: string
          id?: string
          last_error?: string | null
          recipient_phone?: string
          status?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'sms_queue_announcement_id_fkey'
            columns: ['announcement_id']
            isOneToOne: false
            referencedRelation: 'announcements'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'sms_queue_tenant_id_fkey'
            columns: ['tenant_id']
            isOneToOne: false
            referencedRelation: 'tenants'
            referencedColumns: ['id']
          },
        ]
      }
      sms_usage: {
        Row: {
          created_at: string
          id: string
          kind: string
          message_sid: string | null
          price: number | null
          price_unit: string | null
          segments: number
          status: string
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          kind: string
          message_sid?: string | null
          price?: number | null
          price_unit?: string | null
          segments?: number
          status: string
          tenant_id: string
        }
        Update: {
          created_at?: string
          id?: string
          kind?: string
          message_sid?: string | null
          price?: number | null
          price_unit?: string | null
          segments?: number
          status?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: 'sms_usage_tenant_id_fkey'
            columns: ['tenant_id']
            isOneToOne: false
            referencedRelation: 'tenants'
            referencedColumns: ['id']
          },
        ]
      }
      task_assignees: {
        Row: {
          created_at: string
          event_id: string
          official_id: string
          task_id: string
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          event_id: string
          official_id: string
          task_id: string
          tenant_id: string
        }
        Update: {
          created_at?: string
          event_id?: string
          official_id?: string
          task_id?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: 'task_assignees_official_event_fkey'
            columns: ['official_id', 'event_id']
            isOneToOne: false
            referencedRelation: 'official_events'
            referencedColumns: ['official_id', 'event_id']
          },
          {
            foreignKeyName: 'task_assignees_official_tenant_fkey'
            columns: ['official_id', 'tenant_id']
            isOneToOne: false
            referencedRelation: 'officials'
            referencedColumns: ['id', 'tenant_id']
          },
          {
            foreignKeyName: 'task_assignees_task_event_fkey'
            columns: ['task_id', 'event_id']
            isOneToOne: false
            referencedRelation: 'tasks'
            referencedColumns: ['id', 'event_id']
          },
        ]
      }
      task_events: {
        Row: {
          action: string
          actor_name: string | null
          actor_user_id: string | null
          created_at: string
          event_id: string
          id: string
          task_id: string
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_name?: string | null
          actor_user_id?: string | null
          created_at?: string
          event_id: string
          id?: string
          task_id: string
          tenant_id: string
        }
        Update: {
          action?: string
          actor_name?: string | null
          actor_user_id?: string | null
          created_at?: string
          event_id?: string
          id?: string
          task_id?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: 'task_events_task_id_fkey'
            columns: ['task_id']
            isOneToOne: false
            referencedRelation: 'tasks'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'task_events_tenant_id_fkey'
            columns: ['tenant_id']
            isOneToOne: false
            referencedRelation: 'tenants'
            referencedColumns: ['id']
          },
        ]
      }
      task_item_events: {
        Row: {
          action: string
          actor_name: string | null
          actor_user_id: string | null
          created_at: string
          event_id: string
          id: string
          item_id: string
          task_id: string
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_name?: string | null
          actor_user_id?: string | null
          created_at?: string
          event_id: string
          id?: string
          item_id: string
          task_id: string
          tenant_id: string
        }
        Update: {
          action?: string
          actor_name?: string | null
          actor_user_id?: string | null
          created_at?: string
          event_id?: string
          id?: string
          item_id?: string
          task_id?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: 'task_item_events_event_tenant_fkey'
            columns: ['event_id', 'tenant_id']
            isOneToOne: false
            referencedRelation: 'events'
            referencedColumns: ['id', 'tenant_id']
          },
          {
            foreignKeyName: 'task_item_events_item_fkey'
            columns: ['item_id', 'task_id', 'event_id']
            isOneToOne: false
            referencedRelation: 'task_items'
            referencedColumns: ['id', 'task_id', 'event_id']
          },
          {
            foreignKeyName: 'task_item_events_tenant_id_fkey'
            columns: ['tenant_id']
            isOneToOne: false
            referencedRelation: 'tenants'
            referencedColumns: ['id']
          },
        ]
      }
      task_item_ticks: {
        Row: {
          event_id: string
          item_id: string
          task_id: string
          tenant_id: string
          ticked_at: string
          ticked_by: string | null
          ticked_by_name: string | null
        }
        ComputedFields: never
        Insert: {
          event_id: string
          item_id: string
          task_id: string
          tenant_id: string
          ticked_at?: string
          ticked_by?: string | null
          ticked_by_name?: string | null
        }
        Update: {
          event_id?: string
          item_id?: string
          task_id?: string
          tenant_id?: string
          ticked_at?: string
          ticked_by?: string | null
          ticked_by_name?: string | null
        }
        Relationships: [
          {
            foreignKeyName: 'task_item_ticks_event_tenant_fkey'
            columns: ['event_id', 'tenant_id']
            isOneToOne: false
            referencedRelation: 'events'
            referencedColumns: ['id', 'tenant_id']
          },
          {
            foreignKeyName: 'task_item_ticks_item_fkey'
            columns: ['item_id', 'task_id', 'event_id']
            isOneToOne: false
            referencedRelation: 'task_items'
            referencedColumns: ['id', 'task_id', 'event_id']
          },
          {
            foreignKeyName: 'task_item_ticks_tenant_id_fkey'
            columns: ['tenant_id']
            isOneToOne: false
            referencedRelation: 'tenants'
            referencedColumns: ['id']
          },
        ]
      }
      task_items: {
        Row: {
          created_at: string
          event_id: string
          id: string
          label: string
          position: number
          task_id: string
          tenant_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          event_id: string
          id?: string
          label: string
          position: number
          task_id: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          event_id?: string
          id?: string
          label?: string
          position?: number
          task_id?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'task_items_event_tenant_fkey'
            columns: ['event_id', 'tenant_id']
            isOneToOne: false
            referencedRelation: 'events'
            referencedColumns: ['id', 'tenant_id']
          },
          {
            foreignKeyName: 'task_items_task_event_fkey'
            columns: ['task_id', 'event_id']
            isOneToOne: false
            referencedRelation: 'tasks'
            referencedColumns: ['id', 'event_id']
          },
          {
            foreignKeyName: 'task_items_tenant_id_fkey'
            columns: ['tenant_id']
            isOneToOne: false
            referencedRelation: 'tenants'
            referencedColumns: ['id']
          },
        ]
      }
      tasks: {
        Row: {
          color: string | null
          created_at: string
          deadline: string
          description: string | null
          done: boolean
          done_at: string | null
          done_by: string | null
          done_by_name: string | null
          event_id: string
          id: string
          name: string
          stage_id: string
          starts_at: string | null
          tenant_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          color?: string | null
          created_at?: string
          deadline: string
          description?: string | null
          done?: boolean
          done_at?: string | null
          done_by?: string | null
          done_by_name?: string | null
          event_id: string
          id?: string
          name: string
          stage_id: string
          starts_at?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          color?: string | null
          created_at?: string
          deadline?: string
          description?: string | null
          done?: boolean
          done_at?: string | null
          done_by?: string | null
          done_by_name?: string | null
          event_id?: string
          id?: string
          name?: string
          stage_id?: string
          starts_at?: string | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'tasks_event_tenant_fkey'
            columns: ['event_id', 'tenant_id']
            isOneToOne: false
            referencedRelation: 'events'
            referencedColumns: ['id', 'tenant_id']
          },
          {
            foreignKeyName: 'tasks_stage_tenant_fkey'
            columns: ['stage_id', 'tenant_id']
            isOneToOne: false
            referencedRelation: 'event_stages'
            referencedColumns: ['id', 'tenant_id']
          },
        ]
      }
      tenants: {
        Row: {
          color_palette: string
          created_at: string
          feature_flags: NonNullable<Json>
          id: string
          is_active: boolean
          name: string
          slug: string
          sms_period_start: string
          sms_sender_id: string | null
          tier: string
        }
        ComputedFields: never
        Insert: {
          color_palette?: string
          created_at?: string
          feature_flags?: NonNullable<Json>
          id?: string
          is_active?: boolean
          name: string
          slug: string
          sms_period_start?: string
          sms_sender_id?: string | null
          tier?: string
        }
        Update: {
          color_palette?: string
          created_at?: string
          feature_flags?: NonNullable<Json>
          id?: string
          is_active?: boolean
          name?: string
          slug?: string
          sms_period_start?: string
          sms_sender_id?: string | null
          tier?: string
        }
        Relationships: []
      }
      user_ice_contacts: {
        Row: {
          name: string | null
          phone: string | null
          relation: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          name?: string | null
          phone?: string | null
          relation?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          name?: string | null
          phone?: string | null
          relation?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      user_preferences: {
        Row: {
          created_at: string
          language: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          language: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          language?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      user_roles: {
        Row: {
          created_at: string
          id: string
          role: string
          tenant_id: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          role: string
          tenant_id?: string | null
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          role?: string
          tenant_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: 'user_roles_tenant_id_fkey'
            columns: ['tenant_id']
            isOneToOne: false
            referencedRelation: 'tenants'
            referencedColumns: ['id']
          },
        ]
      }
      workstation_operating_windows: {
        Row: {
          created_at: string
          id: string
          window_end: string
          window_start: string
          workstation_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          window_end: string
          window_start: string
          workstation_id: string
        }
        Update: {
          created_at?: string
          id?: string
          window_end?: string
          window_start?: string
          workstation_id?: string
        }
        Relationships: [
          {
            foreignKeyName: 'workstation_operating_windows_workstation_id_fkey'
            columns: ['workstation_id']
            isOneToOne: false
            referencedRelation: 'workstations'
            referencedColumns: ['id']
          },
        ]
      }
      workstation_todos: {
        Row: {
          created_at: string
          id: string
          instruction_text: string
          item_type: string
          position: number
          workstation_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          instruction_text: string
          item_type?: string
          position?: number
          workstation_id: string
        }
        Update: {
          created_at?: string
          id?: string
          instruction_text?: string
          item_type?: string
          position?: number
          workstation_id?: string
        }
        Relationships: [
          {
            foreignKeyName: 'workstation_todos_workstation_id_fkey'
            columns: ['workstation_id']
            isOneToOne: false
            referencedRelation: 'workstations'
            referencedColumns: ['id']
          },
        ]
      }
      workstations: {
        Row: {
          capacity_ceiling: number
          color: string | null
          created_at: string
          description: string | null
          event_id: string
          id: string
          name: string
          recurring: boolean
          stage_id: string | null
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          capacity_ceiling: number
          color?: string | null
          created_at?: string
          description?: string | null
          event_id: string
          id?: string
          name: string
          recurring?: boolean
          stage_id?: string | null
          tenant_id: string
        }
        Update: {
          capacity_ceiling?: number
          color?: string | null
          created_at?: string
          description?: string | null
          event_id?: string
          id?: string
          name?: string
          recurring?: boolean
          stage_id?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: 'workstations_event_tenant_fkey'
            columns: ['event_id', 'tenant_id']
            isOneToOne: false
            referencedRelation: 'events'
            referencedColumns: ['id', 'tenant_id']
          },
          {
            foreignKeyName: 'workstations_stage_tenant_fkey'
            columns: ['stage_id', 'tenant_id']
            isOneToOne: false
            referencedRelation: 'event_stages'
            referencedColumns: ['id', 'tenant_id']
          },
          {
            foreignKeyName: 'workstations_tenant_id_fkey'
            columns: ['tenant_id']
            isOneToOne: false
            referencedRelation: 'tenants'
            referencedColumns: ['id']
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      anonymize_inactive_users: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      archive_lock_event_of: { Args: { p_row: Json }; Returns: string }
      can_delete_feedback_object: {
        Args: { object_name: string }
        Returns: boolean
      }
      can_insert_feedback: {
        Args: {
          p_event_id: string
          p_id: string
          p_image_path: string
          p_tenant_id: string
          p_user_role: string
        }
        Returns: boolean
      }
      can_read_event: {
        Args: { p_event_id: string; p_tenant_id: string }
        Returns: boolean
      }
      can_read_feedback_object: {
        Args: { object_name: string }
        Returns: boolean
      }
      can_read_ice_contact: { Args: { p_user_id: string }; Returns: boolean }
      can_write_avatar_object: {
        Args: { object_name: string }
        Returns: boolean
      }
      can_write_feedback_object: {
        Args: { object_name: string }
        Returns: boolean
      }
      check_rate_limit: {
        Args: { p_duration_seconds: number; p_key: string; p_limit: number }
        Returns: {
          allowed: boolean
          retry_after_ms: number
        }[]
      }
      claim_participant: {
        Args: {
          p_participant_id: string
          p_tenant_id: string
          p_user_id: string
        }
        Returns: Json
      }
      claim_sms_queue_batch: {
        Args: { p_batch_size: number }
        Returns: {
          announcement_id: string
          attempts: number
          created_at: string
          id: string
          last_error: string | null
          recipient_phone: string
          status: string
          tenant_id: string
          updated_at: string
        }[]
        SetofOptions: {
          from: '*'
          to: 'sms_queue'
          isOneToOne: false
          isSetofReturn: true
        }
      }
      complete_participant_claim: {
        Args: {
          p_event_id: string
          p_participant_id: string
          p_privacy_accepted: boolean
          p_tenant_id: string
          p_user_id: string
        }
        Returns: Json
      }
      confirm_official_invite: {
        Args: {
          p_name: string
          p_privacy_accepted: boolean
          p_token: string
          p_user_id: string
          p_user_phone: string
        }
        Returns: Json
      }
      confirm_official_invite_by_phone: {
        Args: {
          p_privacy_accepted?: boolean
          p_tenant_id?: string
          p_user_id: string
          p_user_phone: string
        }
        Returns: Json
      }
      create_event: {
        Args: {
          p_copy: Json
          p_name: string
          p_source_event_id: string
          p_stage_dates: Json
          p_tenant_id: string
        }
        Returns: Json
      }
      create_official_in_event: {
        Args: {
          p_event_id: string
          p_invite_token_expires_at: string
          p_name: string
          p_phone: string
          p_tenant_id: string
          p_user_id: string
        }
        Returns: Json
      }
      create_tenant_with_defaults: {
        Args: {
          p_admin_name?: string
          p_admin_user_id?: string
          p_name: string
          p_slug: string
        }
        Returns: Json
      }
      create_workstation: {
        Args: {
          p_capacity_ceiling?: number
          p_color?: string
          p_description?: string
          p_event_id: string
          p_name?: string
          p_recurring?: boolean
          p_stage_id?: string
          p_tenant_id: string
          p_todos?: Json
          p_windows?: Json
        }
        Returns: string
      }
      delete_inactive_ice_contacts: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      delete_inactive_push_subscriptions: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      ensure_admin_roster_row: {
        Args: { p_tenant_id: string; p_user_id: string }
        Returns: Json
      }
      get_admin_dashboard_cached: {
        Args: { p_event_id?: string; p_tenant_id: string }
        Returns: Json
      }
      get_admin_event_cached: {
        Args: { p_event_id?: string; p_tenant_id: string }
        Returns: Json
      }
      get_admin_workstations_cached: {
        Args: { p_event_id?: string; p_tenant_id: string }
        Returns: Json
      }
      get_event_info_cached: {
        Args: { p_event_id?: string; p_tenant_id: string }
        Returns: Json
      }
      get_last_sign_in_at: { Args: { p_user_id: string }; Returns: string }
      get_official_home_cached: {
        Args: { p_tenant_id: string; p_user_id: string }
        Returns: Json
      }
      get_user_id_by_phone: { Args: { p_phone: string }; Returns: string }
      get_user_role: { Args: { p_tenant_id: string }; Returns: string }
      grant_system_admin: { Args: { p_user_id: string }; Returns: Json }
      grant_tenant_admin: {
        Args: { p_tenant_id: string; p_user_id: string }
        Returns: Json
      }
      import_participants: {
        Args: { p_rows: Json; p_stage_id: string; p_tenant_id: string }
        Returns: Json
      }
      is_event_member: { Args: { p_event_id: string }; Returns: boolean }
      is_event_participant: { Args: { p_event_id: string }; Returns: boolean }
      is_on_workstation_shift: {
        Args: {
          p_timeslot_end: string
          p_timeslot_start: string
          p_workstation_id: string
        }
        Returns: boolean
      }
      is_own_official_row: { Args: { p_official_id: string }; Returns: boolean }
      is_system_admin: { Args: Record<PropertyKey, never>; Returns: boolean }
      is_task_assignee: { Args: { p_task_id: string }; Returns: boolean }
      leave_own_participant_entry: {
        Args: { p_participant_id: string }
        Returns: Json
      }
      list_gdpr_avatar_cleanup: {
        Args: Record<PropertyKey, never>
        Returns: {
          avatar_url: string
          row_id: string
          row_kind: string
          row_tenant_id: string
        }[]
      }
      list_gdpr_feedback_cleanup: {
        Args: Record<PropertyKey, never>
        Returns: {
          feedback_id: string
          feedback_tenant_id: string
          image_path: string
        }[]
      }
      mark_official_event_seen: {
        Args: { p_event_id: string }
        Returns: undefined
      }
      publish_event: {
        Args: { p_event_id: string; p_tenant_id: string }
        Returns: boolean
      }
      release_rate_limit: { Args: { p_key: string }; Returns: undefined }
      remove_official: {
        Args: { p_official_id: string; p_tenant_id: string }
        Returns: Json
      }
      remove_official_from_event: {
        Args: { p_event_id: string; p_official_id: string; p_tenant_id: string }
        Returns: Json
      }
      reorder_event_info_sections: {
        Args: { p_event_id: string; p_ids: string[]; p_tenant_id: string }
        Returns: undefined
      }
      revoke_system_admin: { Args: { p_user_id: string }; Returns: Json }
      revoke_tenant_admin: {
        Args: { p_tenant_id: string; p_user_id: string }
        Returns: Json
      }
      save_assignments_batch: {
        Args: {
          p_additions: Json
          p_deletions: string[]
          p_status_updates: Json
          p_tenant_id: string
        }
        Returns: {
          created_at: string
          event_id: string
          id: string
          official_id: string
          slot_index: number
          status: string
          tenant_id: string
          timeslot_end: string
          timeslot_start: string
          todo_id: string | null
          workstation_id: string | null
        }[]
        SetofOptions: {
          from: '*'
          to: 'assignments'
          isOneToOne: false
          isSetofReturn: true
        }
      }
      save_task: {
        Args: {
          p_assignee_ids: string[]
          p_color: string
          p_deadline: string
          p_description: string
          p_done: boolean
          p_event_id: string
          p_name: string
          p_stage_id: string
          p_starts_at: string
          p_task_id: string
          p_tenant_id: string
        }
        Returns: Json
      }
      save_task_items: {
        Args: {
          p_event_id: string
          p_items: Json
          p_task_id: string
          p_tenant_id: string
        }
        Returns: Json
      }
      save_task_with_items: {
        Args: {
          p_assignee_ids: string[]
          p_color: string
          p_deadline: string
          p_description: string
          p_done: boolean
          p_event_id: string
          p_items: Json
          p_name: string
          p_stage_id: string
          p_starts_at: string
          p_task_id: string
          p_tenant_id: string
        }
        Returns: Json
      }
      scheduling_warning_counts: {
        Args: { p_event_id: string; p_tenant_id: string }
        Returns: {
          double_booked: number
          earliest_day: string
          earliest_stage_id: string
          earliest_timeslot_start: string
          over_capacity: number
          time_off_clash: number
        }[]
      }
      set_own_participant_sms_opt_out: {
        Args: { p_opt_out: boolean; p_tenant_id: string }
        Returns: number
      }
      set_task_done: {
        Args: { p_done: boolean; p_task_id: string }
        Returns: Json
      }
      set_task_item_ticked: {
        Args: { p_item_id: string; p_ticked: boolean }
        Returns: Json
      }
      shares_event_with_caller: {
        Args: { p_official_id: string }
        Returns: boolean
      }
      shares_shift_with_caller: {
        Args: {
          p_timeslot_end: string
          p_timeslot_start: string
          p_workstation_id: string
        }
        Returns: boolean
      }
      submit_participant_claim: {
        Args: {
          p_event_id: string
          p_participant_id: string
          p_privacy_accepted: boolean
          p_tenant_id: string
          p_user_id: string
        }
        Returns: Json
      }
      switch_participant_claimant: {
        Args: { p_conflict_id: string; p_event_id: string; p_tenant_id: string }
        Returns: Json
      }
      sync_event_stages: {
        Args: { p_event_id: string; p_stages: Json; p_tenant_id: string }
        Returns: undefined
      }
      sync_participant_role: {
        Args: { p_tenant_id: string; p_user_id: string }
        Returns: undefined
      }
      update_feedback_status: {
        Args: { p_feedback_id: string; p_status: string }
        Returns: Json
      }
      update_workstation: {
        Args: {
          p_capacity_ceiling: number
          p_color?: string
          p_description?: string
          p_name: string
          p_recurring: boolean
          p_set_color?: boolean
          p_stage_id?: string
          p_tenant_id: string
          p_todos?: Json
          p_windows?: Json
          p_workstation_id: string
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

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, 'public'>]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema['Tables'] & DefaultSchema['Views'])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Views'])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Views'])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema['Tables'] & DefaultSchema['Views'])
    ? (DefaultSchema['Tables'] & DefaultSchema['Views'])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema['Tables']
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables']
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema['Tables']
    ? DefaultSchema['Tables'][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema['Tables']
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables']
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema['Tables']
    ? DefaultSchema['Tables'][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema['Enums']
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions['schema']]['Enums']
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions['schema']]['Enums'][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema['Enums']
    ? DefaultSchema['Enums'][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema['CompositeTypes']
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions['schema']]['CompositeTypes']
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions['schema']]['CompositeTypes'][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema['CompositeTypes']
    ? DefaultSchema['CompositeTypes'][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const
